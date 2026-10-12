/* HSF Operator (Pass 5.0C).

   Built around the Operator's three standing jobs and nothing else:
     ORDERS    acknowledge orders, keep customer communication excellent
     SATURDAY  one recommended plan, top-three drivers, APPROVE & SEND ALL ROUTES,
               and the required day-before texts
     MONEY     is everything in, and what has to be chased
     PROBLEMS  exceptions only — a normal successful delivery never appears
     MORE      standards, availability, reviews/credits, photos, raw export

   AUTH (5.0C): this device is REGISTERED once with the long Operator setup
   code, and the server issues a high-entropy device token (only its hash is
   stored server-side). Day to day the human sees a 4-digit PIN, which never
   leaves the device and is never an API credential — it only unlocks the
   stored token. Devices are revocable from MORE. */

(function () {
  'use strict';

  var OPERATOR_BUILD = 'Operator 5.0H.120.7';

  var state = {
    screen: 'today',
    /* The day's plan is shown on a map, above its stops, unless HIDE MAP is tapped (owner-review-train-3). */
    showMap: true,
    token: '',
    orders: [],
    drivers: [],
    routes: [],
    routeDetail: null,
    routeDate: nextSaturday(),
    plan: null,
    identity: '',
    storagePersistent: false,
    online: navigator.onLine !== false
  };

  /* Local UI persistence — never business data, which lives in D1. */
  var UI_KEY = 'hsfOperatorUi_v1';        // last tab + selected date
  var DRAFT_KEY = 'hsfOperatorDraft_v1';  // an order typed but not yet imported

  function loadUi() {
    try { return JSON.parse(localStorage.getItem(UI_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveUi() {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({ screen: state.screen, routeDate: state.routeDate }));
    } catch (e) { /* a lost tab preference is not worth an error */ }
  }
  function loadDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveDraft(d) {
    try {
      if (d) localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
      else localStorage.removeItem(DRAFT_KEY);
    } catch (e) {}
  }

  /* The same best-effort request the Driver app makes. A refusal changes
     nothing except the diagnostic line under MORE. */
  function requestPersistentStorage() {
    try {
      if (!navigator.storage) return;
      var p = navigator.storage.persisted
        ? navigator.storage.persisted()
        : Promise.resolve(false);
      p.then(function (granted) {
        if (granted) { state.storagePersistent = true; return true; }
        return navigator.storage.persist ? navigator.storage.persist() : false;
      }).then(function (granted) { state.storagePersistent = !!granted; });
    } catch (e) { /* nothing to do */ }
  }

  /* ---------- helpers ---------- */

  function el(id) { return document.getElementById(id); }
  /* Times are shown in the business's own timezone. A UTC render made an 8pm
     approval read as tomorrow. */
  function localTime(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString('en-US', {
        timeZone: 'America/New_York', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit'
      });
    } catch (e) { return String(iso); }
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  /* PLAIN ENGLISH FOR THE CODES THE DATABASE STORES (5.0H.22, Part 5).

     The Problems tab headlined every card with the raw `exceptions.type` — a
     person opening it saw ORDER_CHANGE_AFFECTS_PLAN in bold, with the sentence
     that explains it in smaller text underneath. The stop board did the same
     with flags: a customer could carry a pill reading ABSENT_NO_PLACEMENT. And
     the manual-assignment board showed a driver's raw NEEDS_TRAINING, while
     three other screens in this same file already translated it.

     Harlan has never seen these words and has no reason to learn them. Anything
     not in the table falls back to the code with its underscores removed —
     ugly but readable, and a signal to add it here. */
  var PROBLEM_WORDS = {
    UNPAID: 'Not paid',
    PAYMENT_UNVERIFIED: 'Payment not confirmed yet',
    PAYMENT_MISMATCH: 'Amount collected does not match',
    ORDER_CHANGE_AFFECTS_PLAN: 'Order changed after the day was sent',
    ORDER_CHANGED_AFTER_APPROVAL: 'Order changed after the day was sent',
    RELOAD: 'Driver needs another load',
    CANCELLATION: 'Customer cancelled',
    COMPLAINT: 'Customer complaint',
    DAMAGE: 'Damage or safety issue',
    SOURCE_STALLED: 'Orders are not arriving',
    CAPACITY_UNKNOWN: 'Truck capacity not known'
  };
  /* FLAG_WORDS IS GONE (5.0H.56 continuation).

     It translated stop flags — ABSENT_NO_PLACEMENT into "Nobody home, no drop
     instructions" — for `paintBoard`, which was deleted with the two cards that
     said "Loading…" forever. Nothing else ever called it, and the server's
     assignment board does not send flags at all, so there is nothing left to
     translate.

     Worth recording because a contract test asserted on this table and passed
     for as long as the dead code holding it existed. A rule that guards
     unreachable code guards nothing; the live rule is now that no raw enum
     reaches the screen, which is what that rule was always trying to say. */
  function plainWords(map, code) {
    var key = String(code || '').toUpperCase();
    return map[key] || key.replace(/_/g, ' ').toLowerCase()
      .replace(/^./, function (c) { return c.toUpperCase(); });
  }
  function trainingWords(status) {
    return String(status || '').toUpperCase() === 'READY' ? 'TRAINED' : 'NEEDS TRAINING';
  }

  /* THE SATURDAY EVERYBODY MEANS (5.0H.71).
     This computed a delta from LOCAL parts and then serialised through UTC, so
     after 8pm on a Saturday it returned NEXT Saturday — skipping the day the
     drivers were still finishing. */
  function nextSaturday() { return HSFBusinessDate.nextSaturday(); }
  var toastTimer = null;
  function toast(msg) {
    var t = el('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3200);
  }

  /* The Driver app's service worker is registered for this whole origin. Driver
     4.7 bypasses /api/ and /operator/ before it can answer, so having the Driver
     app installed is no longer a problem — and warning about it anyway sent the
     operator off to find a laptop for no reason.

     What IS still a problem is a phone carrying an OLD Driver service worker
     (4.6.1 or earlier) that has not been reopened with signal yet. So instead of
     assuming, probe once: if /api/health does not come back as live JSON, a
     stale worker is in the way and we say exactly how to clear it. */
  var swProbed = false;
  function warnIfDriverServiceWorker() {
    if (swProbed) return;
    swProbed = true;
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
    fetch('/api/health', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (!d || d.ok !== true) throw new Error('not live'); })
      .catch(function () {
        if (document.getElementById('swWarn')) return;
        var d = document.createElement('div');
        d.id = 'swWarn';
        d.className = 'banner';
        d.style.background = '#b45309';
        d.textContent = 'An older Driver app on this phone is intercepting these requests. ' +
          'Open the HSF Driver app once with signal to let it update, then reload this page.';
        document.body.insertBefore(d, document.body.firstChild);
      });
  }

  function api(path, options) {
    options = options || {};
    /* NOTHING PROTECTED LEAVES A LOCKED DEVICE (5.0H.11, Gate 6).

       Hiding a screen is a presentation decision; refusing the call is a
       security one. A timer, a retry, a service-worker message or a restored
       screen could all reach api() after the app locked, and the token is
       still in memory — so the request would have succeeded. The one
       exception is the auth surface itself, which is how a locked device gets
       unlocked. */
    if (state.locked && !/^\/operator\/(enroll|device-request)/.test(path)) {
      return Promise.reject(new Error('This device is locked. Enter the PIN first.'));
    }
    var headers = { 'Authorization': 'Bearer ' + state.token };
    if (options.body) headers['Content-Type'] = 'application/json';
    warnIfDriverServiceWorker();
    var isWrite = !!options.method && options.method !== 'GET' && !/^\/operator\/(enroll|device-request|push-subscription)/.test(path);
    return fetch('/api' + path, {
      method: options.method || 'GET',
      headers: headers,
      cache: 'no-store',
      body: options.body ? JSON.stringify(options.body) : undefined
    }).then(function (res) {
      /* EVERY ANSWERED WRITE MAKES TODAY OLD (DP1). Counted here, where every write passes, so no
         sheet has to remember to say so; TODAY re-reads itself when the sheet it came from closes.
         A refused write may still have changed nothing — re-reading is cheap and never wrong. */
      if (isWrite) noteWrite();
      /* NOT EVERY ANSWER IS DATA (5.0H.80H, the Saturday-morning hotfix).

         This called res.json() on whatever came back and turned any failure
         into "Bad JSON from server". On a Saturday morning at the barn that is
         what the owner saw after SUGGEST ASSIGNMENTS had already written the
         draft — so a suggestion that had worked read as one that had failed,
         and he pressed it three times. Two things can hand this app a body
         that is not JSON: Cloudflare answering for a Worker that hit a limit
         or timed out (an HTML error page), and a phone with weak signal whose
         body was cut off part-way. Neither is "bad JSON"; each has a plain
         cause and a plain thing to do next, and they are told apart here. */
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { data = null; }
        var ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (data === null || typeof data !== 'object') {
          var err0 = new Error(notDataWords(res.status, ct, text));
          err0.status = res.status;
          err0.notData = true;
          err0.bodyHead = String(text || '').slice(0, 200);
          throw err0;
        }
        if (!res.ok || data.ok === false) {
          var msg = (data.error && data.error.message) || ('HTTP ' + res.status);
          var err = new Error(msg);
          err.status = res.status;
          err.payload = data;
          throw err;
        }
        return data;
      });
    });
  }

  /* ONE SAFE MUTATION (5.0H.81B).
   *
   * On 12 September the Operator tapped SUGGEST ASSIGNMENTS three times before
   * nine in the morning. Every tap COMMITTED a draft and every reply came back
   * unreadable, so all three read as failures — and each tap minted a fresh
   * write key, which made each one a genuinely new operation the server was
   * right to perform. Seven drafts, no approval, and a driver at the barn with
   * no route.
   *
   * The lesson is not "show a better error". It is that a mutation has FOUR
   * outcomes, not two, and the client has to tell them apart:
   *
   *   COMMITTED  the server answered and it worked.
   *   REJECTED   the server answered and said no, with a reason. An answer.
   *   SAVED      the reply was lost or unreadable, and asking again proved the
   *              work is there. Not a failure.
   *   RETRY      the reply was lost, and asking again proved it is not there.
   *
   * A LOGICAL INTENT KEEPS ITS KEY. The key identifies what the person meant,
   * not which tap they made, so repeating the same intent converges instead of
   * stacking up. Where an endpoint spends keys (SUGGEST), asking again with the
   * same key IS the reconciliation: the server either does it or says it is
   * already done. Where the end state is what matters (assign, pin), the
   * canonical state is read back instead.
   */
  function mutate(path, body, opts) {
    opts = opts || {};
    var payload = {};
    for (var k in (body || {})) if (Object.prototype.hasOwnProperty.call(body, k)) payload[k] = body[k];
    if (opts.intent) payload[opts.keyField || 'idempotency_key'] = opts.intent;

    var send = function () {
      return api(path, { method: opts.method || 'POST', body: payload });
    };
    return send().then(function (data) {
      return { state: 'COMMITTED', data: data };
    }, function (err) {
      /* A refusal HSF wrote itself is an answer; nothing is unknown about it. */
      if (err && err.payload && err.payload.error && !err.notData) {
        return { state: 'REJECTED', message: err.message, error: err.payload.error };
      }
      /* Anything else — an error page, a cut-off body, a dead connection —
         leaves the commit state unknown, which is the state that hurt. */
      if (opts.intent && opts.sameKeyRetry) {
        return send().then(function (data) {
          return { state: 'SAVED', data: data, recovered: true };
        }, function (again) {
          if (again && again.payload && again.payload.error && !again.notData) {
            return { state: 'REJECTED', message: again.message, error: again.payload.error };
          }
          return verifyOrRetry(opts, err);
        });
      }
      return verifyOrRetry(opts, err);
    });
  }

  function verifyOrRetry(opts, err) {
    var words = (err && err.message) || 'HSF did not answer';
    if (!opts.verify) return Promise.resolve({ state: 'UNKNOWN', message: words });
    return opts.verify().then(function (landed) {
      return landed
        ? { state: 'SAVED', message: 'Saved.', recovered: true }
        : { state: 'RETRY', message: words };
    }, function () { return { state: 'UNKNOWN', message: words }; });
  }

  /* What the person is told, from the outcome and what they were doing. */
  function mutationWords(res, what) {
    if (res.state === 'COMMITTED') return null;
    if (res.state === 'SAVED') return what + ' saved. The reply was lost, so HSF checked.';
    if (res.state === 'REJECTED') return res.message;
    if (res.state === 'RETRY') return 'NOT SAVED — ' + what.toLowerCase() + ' did not go through. Try again.';
    return 'HSF could not tell whether ' + what.toLowerCase() + ' saved. Reopen the day before trying again.';
  }

  /* The sentence for an answer that was not data — status and kind, never a
     guess at what the body meant. */
  function notDataWords(status, contentType, text) {
    var head = String(text || '').trim();
    var html = /html/.test(contentType) || /^<!doctype|^<html/i.test(head);
    if (!head) {
      return 'HSF sent back an empty answer (HTTP ' + status + '). ' +
        'Check your signal and try again.';
    }
    if (html && status >= 500) {
      return 'HSF had a problem answering (HTTP ' + status + '). ' +
        'Anything you saved before this is kept. Try again in a moment.';
    }
    if (html) {
      return 'Something between this phone and HSF answered instead of HSF ' +
        '(HTTP ' + status + '). Check your signal or Wi-Fi sign-in and try again.';
    }
    return 'The answer from HSF was cut off before it finished (HTTP ' + status + '). ' +
      'Check your signal and try again. Anything you saved before this is kept.';
  }

  /* ---------- device enrollment + local PIN ----------

     The security model, stated plainly:
       * The 4-digit PIN NEVER leaves this device and is never an API
         credential. It only unlocks the device token stored here.
       * The device token is high-entropy, issued by the server once, and the
         server keeps only its SHA-256 hash.
       * Enrolling requires the owner's long admin secret, once per device.
       * Any device can be revoked from MORE → Operator devices.
     -------------------------------------------------------------------- */

  var DEVICE_KEY = 'hsfOperatorDevice_v1';   // { token, identity, pinHash, label, open?, deviceId? }

  function loadDevice() {
    try { return JSON.parse(localStorage.getItem(DEVICE_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveDevice(d) { localStorage.setItem(DEVICE_KEY, JSON.stringify(d)); }
  function forgetDevice() { localStorage.removeItem(DEVICE_KEY); }

  /* The PIN is only ever compared locally, and only as a hash — so a glance at
     local storage does not reveal it. */
  function pinHash(pin) {
    var data = new TextEncoder().encode('hsf-operator-pin:' + pin);
    return crypto.subtle.digest('SHA-256', data).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    });
  }

  /* THE LOCKED STATE, SET IN ONE PLACE (5.0H.11, Gate 6).

     `hidden` alone was not enough: `.tabs` is declared `display: flex` in two
     media blocks, and a `display` rule beats the UA's `[hidden] {display:none}`
     — so the tab bar stayed on screen and tappable while the app was locked.
     A locked attribute on <body> drives a rule that cannot be overridden, and
     the same attribute is what the API layer and the tab handler check. One
     source of truth for "is this device allowed to do anything yet". */
  function setLocked(locked) {
    state.locked = !!locked;
    try { document.body.setAttribute('data-locked', locked ? '1' : '0'); } catch (e) {}
    var tabs = el('tabs'); if (tabs) tabs.hidden = !!locked;
    var lock = el('lockBtn'); if (lock) lock.hidden = !!locked;
    var more = el('moreBtn'); if (more) more.hidden = !!locked;
    var alerts = el('alertsBtn'); if (alerts) alerts.hidden = !!locked;
    var menuB = el('menuBtn'); if (menuB) menuB.hidden = !!locked;
    if (locked) closeBarMenu();
    paintHeaderChrome();
    if (!locked) paintAlertsChip();
    /* Nothing protected is left on screen behind the auth card. */
    if (locked) { var m = el('main'); if (m) m.innerHTML = ''; }
  }

  /* REVIEW WORLD ONE-TAP ENTRY. /api/review/enter (which exists only on a fake-data preview) stores a
     device marked review:'REVIEW_WORLD' with no PIN. Only such a device, and only on a preview host
     or a local dev server, skips the PIN: the token is still checked by the server on every call, and
     the production host never matches. */
  function isReviewDevice(d) {
    var h = String(location.hostname || '');
    return !!(d && d.token && d.review === 'REVIEW_WORLD' &&
      (/^[a-z0-9-]+\.sop-20i\.pages\.dev$/.test(h) || h === 'localhost' || h === '127.0.0.1'));
  }

  function isOpenDevice() {
    var d = loadDevice();
    return !!(d && d.token && d.open === true);
  }

  function showPin() {
    var rd = loadDevice();
    if (isReviewDevice(rd)) {
      state.token = rd.token;
      state.identity = rd.identity;
      return api('/operator/enroll').then(function () { showApp(); }).catch(function () {
        forgetDevice();
        showEnroll();
        var e = el('enrollErr');
        if (e) { e.textContent = 'This review phone was reset. Open your review link again.'; e.hidden = false; }
      });
    }
    setLocked(true);
    el('pinCard').hidden = false;
    el('enrollCard').hidden = true;
    setTimeout(function () { var i = el('pinInput'); if (i) i.focus(); }, 60);
  }
  var OP_REQ_KEY = 'hsfOperatorPairRequest_v1';   // { nonce, request_id, identity }

  function opRequest() {
    try { return JSON.parse(localStorage.getItem(OP_REQ_KEY) || 'null'); } catch (e) { return null; }
  }
  function setOpRequest(r) {
    try {
      if (r) localStorage.setItem(OP_REQ_KEY, JSON.stringify(r));
      else localStorage.removeItem(OP_REQ_KEY);
    } catch (e) {}
  }
  function newNonce() {
    var b = new Uint8Array(32);
    crypto.getRandomValues(b);
    var out = '';
    for (var i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
    return out;
  }
  function deviceLabel() {
    var ua = navigator.userAgent || '';
    var dev = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : 'Computer';
    var br = /CriOS|Chrome/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : 'Safari';
    var typed = (el('deviceLabel') && el('deviceLabel').value.trim()) || '';
    return (typed ? typed + ' · ' : '') + dev + ' · ' + br;
  }

  /* Which half of the enrollment screen to show. Nothing here reveals data:
     it asks only whether any trusted phone exists to do the approving. */
  function showEnroll() {
    setLocked(true);
    el('pinCard').hidden = true;
    el('enrollCard').hidden = true;
    var nc = el('nameCard'); if (nc) nc.hidden = true;

    var waiting = opRequest();
    if (waiting) { el('enrollCard').hidden = false; showEnrollWaiting(waiting); return; }

    /* OWNER DECISION 2026-10-08 (Operator 5.0H.117): the first screen is "Who's using this phone?" and a
       tap on a name enrols the phone. The server says whether that is switched on; until it answers
       nothing is drawn (so the owner-secret form never flashes), and a server that says no, or cannot
       be reached, shows the old card exactly as before. */
    var asked = fetch('/api/operator/device-request?state=1', { cache: 'no-store' })
      .then(function (r) { return r.json(); });
    var timeout = new Promise(function (_, rej) { setTimeout(function () { rej(new Error('slow')); }, 8000); });
    Promise.race([asked, timeout])
      .then(function (d) {
        if (d && d.name_enroll === true && nc) {
          el('enrollCard').hidden = true;
          nc.hidden = false;
          return;
        }
        el('enrollCard').hidden = false;
        var canApprove = !!(d && d.can_request_approval);
        el('approveOnceBox').hidden = !canApprove;
        el('bootstrapBox').hidden = canApprove;
        el('bootstrapToggle').hidden = !canApprove;
        el('approveWaitBox').hidden = true;
        if (!canApprove) {
          /* 5.0H.14: no short code exists any more. The first phone is
             approved with the owner's already-configured admin secret, run
             once as an audited command — nothing is minted, texted, displayed
             or typed as a short code. */
          el('bootstrapWhy').textContent = 'This is the first Operator phone, so it is ' +
            'connected with the owner secret. Every phone after it is approved from a ' +
            'phone that is already connected.';
        }
      })
      .catch(function () {
        /* Offline or the endpoint is unreachable: fall back to the path that
           does not depend on another phone being reachable. */
        el('enrollCard').hidden = false;
        el('approveOnceBox').hidden = true;
        el('bootstrapBox').hidden = false;
        el('bootstrapToggle').hidden = true;
        el('bootstrapWhy').textContent = 'Could not reach the server. Connecting a phone ' +
          'needs a connection; try again when you have one.';
      });
  }

  function showEnrollWaiting(req) {
    el('approveOnceBox').hidden = true;
    el('bootstrapBox').hidden = true;
    el('bootstrapToggle').hidden = true;
    el('approveWaitBox').hidden = false;
    el('approveWaitWho').textContent =
      'Asked to set this phone up as ' + (req.display_name || req.identity);
    startOpPolling();
  }

  var opPollTimer = null;
  function startOpPolling() {
    if (opPollTimer) return;
    var tick = function () {
      opPollTimer = null;
      if (!opRequest()) return;
      checkOpRequest().then(function (done) {
        if (!done) opPollTimer = setTimeout(tick, 5000);
      });
    };
    opPollTimer = setTimeout(tick, 3000);
  }

  function checkOpRequest() {
    var req = opRequest();
    if (!req) return Promise.resolve(true);
    return fetch('/api/operator/device-request?nonce=' + encodeURIComponent(req.nonce), { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (d) { return { r: r, d: d }; }); })
      .then(function (res) {
        var d = res.d;
        if (d.status === 'APPROVED' && d.device_token) {
          var pin = (el('newPin') && el('newPin').value.trim()) || '';
          if (!/^\d{4,8}$/.test(pin)) {
            el('enrollErr').textContent = 'Approved. Now choose the PIN for this phone (3131) and it will finish.';
            el('enrollErr').hidden = false;
            return false;                       // keep the token until a PIN exists
          }
          return pinHash(pin).then(function (h) {
            saveDevice({ token: d.device_token, identity: d.identity, pinHash: h, label: deviceLabel() });
            setOpRequest(null);
            state.token = d.device_token;
            state.identity = d.identity;
            toast('Approved — this phone is set up as ' + (d.display_name || d.identity));
            showApp();
            return true;
          });
        }
        if (d.status === 'DENIED' || d.status === 'EXPIRED' || (!res.r.ok && res.r.status !== 200)) {
          setOpRequest(null);
          el('enrollErr').textContent = d.status === 'DENIED'
            ? 'That request was not approved.'
            : 'That request timed out — ask again.';
          el('enrollErr').hidden = false;
          showEnroll();
          return true;
        }
        return false;
      })
      .catch(function () { return false; });
  }

  var IDENTITY_NAME = { BRAY: 'Bray Holcomb', OPERATOR: 'Lyle Ashcroft', ADMIN: 'Admin' };

  function showApp() {
    var pc = el('pinCard'); if (pc) pc.hidden = true;
    var ec = el('enrollCard'); if (ec) ec.hidden = true;
    setLocked(false);
    var who = el('barIdentity');
    if (who) who.textContent = IDENTITY_NAME[state.identity] || state.identity || 'Signed in';
    /* A phone that stays signed in has nothing to lock: the header LOCK button would only reload into
       the same screen. SIGN OUT OF THIS PHONE is in MORE (5.0H.117). */
    if (isOpenDevice()) { var lb = el('lockBtn'); if (lb) lb.hidden = true; }
    var ui = loadUi();
    if (ui.screen) state.screen = ui.screen;
    /* A REMEMBERED DAY IS STILL A DAY THAT MUST BE REAL. A corrupted or
       part-written localStorage value used to become the selected date
       unchecked, and every heading on the screen then named `Invalid Date`. */
    if (ui.routeDate) adoptRouteDate(ui.routeDate);
    /* A TAPPED ALERT OPENS WHERE IT IS ABOUT (OCP1). The service worker sends the phone to
       /operator/#<screen> — #today, #activity, #money, #orders or #day:YYYY-MM-DD. */
    adoptDeepLink();
    requestPersistentStorage();
    render();
  }

  /* THE ADDRESS OF AN ALERT (notify-deeplink-1). A notification and a "What changed" row both carry
     /operator/#to=<screen>&date=&open=&order=&driver=&stop=&item=&card=&task=&ev=, built on the server
     by notify-target.mjs notifyUrl() and read here by parseDeepLink(), the ES5 twin of that grammar
     (tests/backend/notify-deeplink.test.mjs runs this very function against every address the server
     builds). It names the screen and the exact place on it; `ev` is the alert's own row id and `task`
     the canonical work it points to. Nothing is read from "the newest alert". */
  /* DEEPLINK-PARSER-BEGIN */
  var DL_SCREENS = ['today', 'now', 'routes', 'orders', 'money', 'messages', 'more', 'activity'];
  var DL_PLACES = ['avail', 'plan', 'outreach', 'risk', 'fee', 'order', 'thank', 'recovery', 'dayreview',
    'sources', 'cash', 'reorder', 'dayafter', 'ack'];
  var DL_PARAMS = { to: 'screen', date: 'date', open: 'open', order: 'order_id', driver: 'driver_id', stop: 'stop_id',
    item: 'item_id', card: 'card_key', task: 'task_id', ev: 'notification_id' };
  function parseDeepLink(hash) {
    var h = String(hash || '').replace(/^#/, '');
    if (h.indexOf('to=') !== 0) return null;
    var t = {};
    h.split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i < 1) return;
      var k = kv.slice(0, i), v = '';
      try { v = decodeURIComponent(kv.slice(i + 1)); } catch (e) { v = ''; }
      if (Object.prototype.hasOwnProperty.call(DL_PARAMS, k) && v) t[DL_PARAMS[k]] = v;
    });
    if (DL_SCREENS.indexOf(t.screen) === -1) return null;
    if (t.date && !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) delete t.date;
    if (t.open && DL_PLACES.indexOf(t.open) === -1) delete t.open;
    ['order_id', 'driver_id', 'stop_id', 'item_id', 'card_key', 'task_id', 'notification_id'].forEach(function (k) {
      if (t[k] && !/^[A-Za-z0-9_:\-.|#]{1,160}$/.test(t[k])) delete t[k];
    });
    return t;
  }
  /* DEEPLINK-PARSER-END */

  /* OPEN THE PLACE AN ALERT NAMED. This only SETS WHERE WE ARE; the place itself (a sheet, a scroll to
     a section) is opened by runAlertAfterRender() once the screen has painted. */
  function openAlertTarget(t) {
    if (overlayOpen()) closeSheet();
    state.alertNote = null;
    state.alertPending = t;
    state.focusCard = null;
    state.dayFocus = null;
    var sc = t.screen;
    if (sc === 'now') {
      state.nowDate = t.date && t.date !== HSFBusinessDate.today() ? t.date : null;
      state.nowDriver = t.driver_id || null;
      state.screen = 'now';
    } else if (sc === 'routes') {
      if (t.date) adoptRouteDate(t.date);
      state.dayView = null; state.editRoute = false; state.openStop = null;
      state.dayFocus = t.open === 'avail' || t.open === 'plan' ? t.open : null;
      state.screen = 'routes';
    } else if (sc === 'money') {
      state.moneyDate = t.date || null;
      state.moneyFocus = t.open === 'cash' ? 'cash' : null;
      state.screen = 'money';
    } else if (sc === 'messages') {
      state.msgFilter = t.open === 'reorder' ? 'REORDER' : '';
      state.msgLand = t.open === 'reorder' ? 'REORDER' : null;
      state.screen = 'messages';
    } else if (sc === 'more') {
      state.screen = t.open === 'sources' ? 'more:sources' : 'more';
    } else if (sc === 'today') {
      state.screen = 'today'; state.todayPage = 'lead';
      /* No sheet to open: the card the alert is about is shown and marked (never auto-pressed). */
      if (!t.open && t.card_key && /^[a-z]+:[A-Za-z0-9_:\-.|]+$/.test(t.card_key)) {
        state.focusCard = { key: t.card_key, open: '', at: Date.now(), highlightOnly: true };
      }
    } else {
      state.screen = sc;
    }
  }

  /* Wait for the sheet that was just asked for (its data is fetched first), then hand it to cb. */
  function whenSheet(cb, tries) {
    var body = document.getElementById('sheetBody');
    if (body) { cb(body); return; }
    if ((tries || 0) > 60) return;
    setTimeout(function () { whenSheet(cb, (tries || 0) + 1); }, 100);
  }
  function noteHtml(text) { return '<p>' + esc(text) + '</p>'; }
  /* ONE PLAIN LINE, outside #main (so a repaint cannot erase it), cleared when the person goes elsewhere. */
  function showAlertNote(text) {
    state.alertNote = { text: text, screen: state.screen };
    paintAlertNote();
  }
  function paintAlertNote() {
    var host = document.getElementById('alertNote');
    if (!host) return;
    var n = state.alertNote;
    if (n && n.screen !== state.screen) { state.alertNote = n = null; }
    if (!n) { host.hidden = true; host.innerHTML = ''; return; }
    host.hidden = false;
    host.innerHTML = noteHtml(n.text) + '<button type="button" class="btn btn--quiet btn--sm" data-act="alert-note-ok">OK</button>';
  }
  function noteInSheet(text) {
    whenSheet(function (body) {
      if (body.querySelector('.alertnote')) return;
      var d = document.createElement('div');
      d.className = 'alertnote'; d.setAttribute('role', 'status'); d.innerHTML = noteHtml(text);
      body.insertBefore(d, body.firstChild);
    });
  }
  /* The order sheet, with the line that says why the alert is closed. */
  function orderSheetWithNote(orderId, text) {
    if (!orderId) { showAlertNote(text); return; }
    openOrderSheet(orderId);
    noteInSheet(text);
  }
  function alertGone(t, st) {
    var text = (st && st.line) || 'Already handled: nothing is waiting on this one any more.';
    if (t.order_id && (t.open === 'fee' || t.open === 'order' || t.open === 'ack')) orderSheetWithNote(t.order_id, text);
    else showAlertNote(text);
  }

  /* After the screen has painted: ask whether the alert is still open (one small read), then open its
     place; if somebody already handled it, land on the place and say who and when. */
  function runAlertAfterRender() {
    var t = state.alertPending;
    if (!t) return;
    state.alertPending = null;
    var ask = t.notification_id
      ? api('/operator/alert?ev=' + encodeURIComponent(t.notification_id)).catch(function () { return null; })
      : Promise.resolve(null);
    ask.then(function (st) {
      if (st && st.open === false && st.line) { alertGone(t, st); return; }
      placeOpen(t);
    });
  }
  function placeOpen(t) {
    if (t.task_id && ['risk', 'fee', 'order', 'thank', 'recovery'].indexOf(t.open) !== -1) taskMenuInSheet(t.task_id);
    switch (t.open) {
      case 'dayafter': return dayAfterOpen(null);
      case 'risk': return openRiskSheet(t);
      case 'fee': return t.order_id ? openFeeForOrder(t) : null;
      /* The order confirmation, which for a far order carries the fee (owner 2026-10-12). */
      case 'ack': return t.order_id ? openAck(t.order_id) : null;
      case 'order': return t.order_id ? openOrderSheet(t.order_id) : null;
      case 'thank': return t.item_id ? openThankSheet(t.item_id) : null;
      case 'recovery': return t.item_id ? openRecoveryById(t.item_id) : null;
      case 'dayreview': return t.date ? dayCloseoutSheet(t.date) : null;
      case 'outreach': return t.date ? openOutreachSheet(t.date) : null;
      case 'avail': case 'plan': return landOnDayRegion(t.open === 'avail' ? 'availRegion' : 'planRegion');
      default: return null;
    }
  }
  function landOnDayRegion(id, tries) {
    var node = el(id);
    if (node && state.screen === 'routes') {
      node.classList.add('exc--focus'); node.setAttribute('data-focused', '1');
      landOn(node);
      return;
    }
    if ((tries || 0) < 30) setTimeout(function () { landOnDayRegion(id, (tries || 0) + 1); }, 100);
  }

  /* The text for a customer whose delivery is running tight: the same text and the same two buttons
     (COPY THE TEXT, I SENT IT) TODAY's card shows, opened as a sheet over NOW. */
  function openRiskSheet(t) {
    return api('/operator/today?date=' + encodeURIComponent(HSFBusinessDate.today())).then(function (d) {
      var nx = null;
      (d.needs_you || []).some(function (n) {
        if (n.type === 'PROMISE_AT_RISK' && n.route_stop_id === t.stop_id) { nx = n; return true; }
        return false;
      });
      if (!nx) { alertGone(t, null); return; }
      openSheet({ title: String(nx.title || 'Update the customer').split(' \u2014 ')[0], subtitle: null,
        body: promiseRiskHtml(nx), okLabel: null, cancelLabel: 'Close', staticActions: true });
    }).catch(function (err) { toast('Could not open that: ' + err.message); });
  }

  /* The long-distance fee sheet for an order, whatever phase it is in. A fee already settled opens the
     order, with what happened. */
  function openFeeForOrder(t) {
    return api('/operator/distance').then(function (d) {
      var row = (d.orders || []).filter(function (o) { return o.order_id === t.order_id; })[0];
      if (!row || row.settled || row.phase === 'DONE') {
        var said = row && row.answered_as ? 'Already handled: ' + (row.first_name || 'the customer') + ' answered the fee' +
          (row.answered_by ? ' (recorded by ' + row.answered_by + ')' : '') + '.' : 'Already handled: the long-distance fee is settled.';
        orderSheetWithNote(t.order_id, said);
        return;
      }
      if (row.phase === 'ADDRESS') {
        orderSheetWithNote(t.order_id, 'This order needs its address checked before the fee can be worked out.');
        return;
      }
      return openFeeTextSheet(t.order_id);
    }).catch(function (err) { toast('Could not open that: ' + err.message); });
  }

  function openRecoveryById(id) {
    var known = (state.recoveries || []).some(function (x) { return x.service_recovery_id === id; }) ||
      (state.orders || []).some(function (x) { return x.service_recovery_id === id; });
    if (known) return openRecoverySheet(id);
    return api('/operator/orders').then(function (data) {
      state.orders = data.orders || [];
      state.recoveries = data.service_recovery || [];
      openRecoverySheet(id);
    }).catch(function (err) { toast('Could not open that: ' + err.message); });
  }

  /* The service worker's two messages: go here (when it could not navigate us itself), and an alert
     has landed (re-read the canonical lists in place; no second card, no banner of our own). */
  if ('serviceWorker' in navigator && navigator.serviceWorker.addEventListener) {
    navigator.serviceWorker.addEventListener('message', function (e) {
      var m = e && e.data;
      if (!m) return;
      if (m.type === 'hsf-open' && m.url) {
        var i = String(m.url).indexOf('#');
        if (i >= 0) { try { location.hash = String(m.url).slice(i); } catch (x) { /* nothing */ } }
      } else if (m.type === 'hsf-alert') {
        refreshForAlert();
      }
    });
  }
  /* A FOREGROUND ALERT UPDATES THE CANONICAL LIST IN PLACE. TODAY and the feed are re-read from the
     server; they are drawn from the obligations and problems themselves, one card per task, so the
     same task can never appear twice. */
  function refreshForAlert() {
    if (!state.token || state.locked || overlayOpen()) return false;
    state.alertRefreshes = (state.alertRefreshes || 0) + 1;
    if (state.screen === 'today') { renderToday({ quiet: true }); return true; }
    if (state.screen === 'activity') { renderActivity(); return true; }
    return false;
  }
  window.__hsfAlertLanded = function () { return refreshForAlert(); };

  function adoptDeepLink() {
    var h = String(location.hash || '').replace(/^#/, '');
    if (!h) return false;
    var took = false;
    var dl = parseDeepLink(h);
    if (dl) {
      openAlertTarget(dl);
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* cosmetic */ }
      return true;
    }
    /* THE EXACT CARD (notify-lyle-1). A notification sends /operator/#card=<key>&open=<screen>: TODAY
       opens, finds the card the push was about and opens its main target. `open` is where the feed
       would have gone, used when the card is no longer on this person's TODAY. */
    var cm = /^card=([^&]+)(?:&open=(.+))?$/.exec(h);
    if (cm) {
      var key = '', open = '';
      try { key = decodeURIComponent(cm[1]); open = cm[2] ? decodeURIComponent(cm[2]) : ''; } catch (e) { key = ''; }
      if (/^[a-z]+:[A-Za-z0-9_:\-.]+$/.test(key)) {
        state.focusCard = { key: key, open: open, at: Date.now() };
        state.screen = 'today'; took = true;
      }
    } else
    if (/^day:\d{4}-\d{2}-\d{2}$/.test(h)) { adoptRouteDate(h.slice(4)); state.screen = 'routes'; took = true; }
    else if (['today', 'orders', 'money', 'activity'].indexOf(h) !== -1) { state.screen = h; took = true; }
    /* REORDER OPPORTUNITIES: the evening reminder opens the reorder rows of the customer-message
       queue (owner bug 2026-10-06), and #messages opens the whole queue. #reorders stays an ALIAS
       (customer-messaging-2): 5.0H.106.1 gave it its own screen, and every notification and link
       already sent with it still lands, now on the reorder rows of Customer messages. */
    else if (h === 'reorders') { state.screen = 'messages'; state.msgFilter = 'REORDER'; state.msgLand = 'REORDER'; took = true; }
    else if (h === 'messages') { state.screen = 'messages'; state.msgFilter = ''; took = true; }
    /* NOW (ops-lane-1): #now, or #now:YYYY-MM-DD for one day; #trucks is the same screen. */
    else if (/^(now|trucks)(:\d{4}-\d{2}-\d{2})?$/.test(h)) {
      var nd = /:(\d{4}-\d{2}-\d{2})$/.exec(h);
      state.nowDate = nd ? nd[1] : null; state.nowDriver = null; state.screen = 'now'; took = true;
    }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* cosmetic */ }
    return took;
  }
  window.addEventListener('hashchange', function () {
    if (state.locked || !state.token) return;
    if (adoptDeepLink()) render();
  });

  function unlockWith(device) {
    state.token = device.token;
    state.identity = device.identity;
    return api('/operator/enroll').then(function () {
      showApp();
    });
  }

  /* A PHONE THAT IS ALREADY SIGNED IN HAS NO PIN SCREEN (owner decision 2026-10-08, Operator 5.0H.117).
     A phone enrolled by tapping a name is marked open and just opens. A phone enrolled the old way
     (it still holds a PIN) becomes open the first time the server says name enrolment is on; if the
     server says it is off, or cannot be reached, it asks for its PIN exactly as before. The token is
     still checked by the server on every call, and a revoked phone is sent back to the name screen. */
  function openDirect(device) {
    state.token = device.token;
    state.identity = device.identity;
    return api('/operator/enroll').then(function () { showApp(); }).catch(function (err) {
      if (err && err.status === 401) {
        forgetDevice();
        state.token = '';
        showEnroll();
        return;
      }
      /* No signal is not a sign-out: open the app and let each screen say what it cannot reach. */
      showApp();
    });
  }

  function bootDevice(device) {
    if (device.open === true && !isReviewDevice(device)) { openDirect(device); return; }
    if (isReviewDevice(device)) { showPin(); return; }
    setLocked(true);
    var asked = fetch('/api/operator/device-request?state=1', { cache: 'no-store' }).then(function (r) { return r.json(); });
    var timeout = new Promise(function (_, rej) { setTimeout(function () { rej(new Error('slow')); }, 6000); });
    Promise.race([asked, timeout]).then(function (d) {
      if (d && d.name_enroll === true) {
        var upgraded = {}; for (var k in device) if (Object.prototype.hasOwnProperty.call(device, k)) upgraded[k] = device[k];
        upgraded.open = true;
        try { saveDevice(upgraded); } catch (e) { /* storage refused: still open for this session */ }
        openDirect(upgraded);
      } else showPin();
    }).catch(function () { showPin(); });
  }

  /* ONE TAP ON A NAME ENROLS THIS PHONE (5.0H.117). POST /api/operator/name-enroll mints the same
     operator device token the owner-secret enrol mints; the owner secret is never involved. */
  function enrollByName(identity, btn) {
    var err = el('nameErr'); if (err) err.hidden = true;
    var all = document.querySelectorAll('#nameCard .namepick-btn');
    Array.prototype.forEach.call(all, function (b) { b.disabled = true; });
    fetch('/api/operator/name-enroll', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ identity: identity, label: deviceLabel() })
    }).then(function (r) { return r.json().then(function (d) { return { r: r, d: d }; }); })
      .then(function (res) {
        if (!res.r.ok || res.d.ok === false || !res.d.device_token) {
          throw new Error((res.d && res.d.error && res.d.error.message) || ('HTTP ' + res.r.status));
        }
        saveDevice({ token: res.d.device_token, identity: res.d.identity, open: true,
          deviceId: res.d.device_id, label: deviceLabel() });
        state.token = res.d.device_token;
        state.identity = res.d.identity;
        toast('This phone is set up as ' + (res.d.display_name || res.d.identity));
        showApp();
      })
      .catch(function (e2) {
        Array.prototype.forEach.call(all, function (b) { b.disabled = false; });
        if (err) { err.textContent = 'Could not set this phone up: ' + e2.message; err.hidden = false; }
      });
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.id === 'pinBtn') {
      var device = loadDevice();
      if (!device) { showEnroll(); return; }
      pinHash(el('pinInput').value).then(function (h) {
        if (h !== device.pinHash) {
          el('pinErr').textContent = 'That PIN is not right.';
          el('pinErr').hidden = false;
          el('pinInput').value = '';
          return;
        }
        el('pinErr').hidden = true;
        unlockWith(device).catch(function (err) {
          el('pinErr').textContent = err.status === 401
            ? 'This device was revoked. Register it again.'
            : ('Could not reach High School Firewood: ' + err.message);
          el('pinErr').hidden = false;
        });
      });
    }
    if (t && t.getAttribute && t.getAttribute('data-name-enroll')) {
      enrollByName(t.getAttribute('data-name-enroll'), t);
      return;
    }
    if (t && t.id === 'enrollBtn') {
      var identity = el('identitySel').value;
      var label = el('deviceLabel').value.trim() || 'phone';
      var secret = el('secretInput').value.trim();
      var pin = el('newPin').value.trim();
      el('enrollErr').hidden = true;
      if (!secret) {
        el('enrollErr').textContent = 'Enter the owner secret first. It is the long secret ' +
          'from the owner, not the PIN, and there is no short code.';
        el('enrollErr').hidden = false; return;
      }
      /* The mistake that actually happened: the PIN typed into the secret box.
         Catch it here so the phone explains it instead of the server. */
      if (/^\d{4,8}$/.test(secret)) {
        el('enrollErr').textContent = 'That looks like a PIN, not the owner secret. ' +
          'The owner secret is long. Put your PIN in the box below.';
        el('enrollErr').hidden = false; return;
      }
      if (!/^\d{4,8}$/.test(pin)) { el('enrollErr').textContent = 'Choose a 4-digit PIN.'; el('enrollErr').hidden = false; return; }
      fetch('/api/operator/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        /* 5.0H.14: the owner's long admin secret only. `setup_code` is not
           sent, because nothing mints one any more. */
        body: JSON.stringify({ admin_secret: secret, identity: identity, label: label })
      }).then(function (r) { return r.json().then(function (d) { return { r: r, d: d }; }); })
        .then(function (res) {
          if (!res.r.ok || res.d.ok === false) {
            throw new Error((res.d.error && res.d.error.message) || ('HTTP ' + res.r.status));
          }
          return pinHash(pin).then(function (h) {
            saveDevice({ token: res.d.device_token, identity: res.d.identity, pinHash: h, label: label });
            /* The owner secret is never stored — only the device token is. */
            state.token = res.d.device_token;
            state.identity = res.d.identity;
            toast('This phone is connected. From now on it just asks for your PIN.');
            showApp();
          });
        })
        .catch(function (err) {
          el('enrollErr').textContent = 'Registration failed: ' + err.message;
          el('enrollErr').hidden = false;
        });
    }
    if (t && t.id === 'requestDeviceBtn') {
      var pinNow = (el('newPin') && el('newPin').value.trim()) || '';
      if (!/^\d{4,8}$/.test(pinNow)) {
        el('enrollErr').textContent = 'Choose the PIN for this phone first (3131).';
        el('enrollErr').hidden = false;
        return;
      }
      el('enrollErr').hidden = true;
      t.disabled = true;
      var identity = el('identitySel').value;
      var nonce = newNonce();
      fetch('/api/operator/device-request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ identity: identity, nonce: nonce, device_label: deviceLabel() })
      }).then(function (r) { return r.json().then(function (d) { return { r: r, d: d }; }); })
        .then(function (res) {
          t.disabled = false;
          if (!res.r.ok || res.d.ok === false) {
            throw new Error((res.d.error && res.d.error.message) || ('HTTP ' + res.r.status));
          }
          setOpRequest({
            nonce: nonce, request_id: res.d.request_id,
            identity: res.d.identity, display_name: res.d.display_name
          });
          showEnrollWaiting({ identity: res.d.identity, display_name: res.d.display_name });
        })
        .catch(function (err) {
          t.disabled = false;
          el('enrollErr').textContent = 'Could not ask: ' + err.message;
          el('enrollErr').hidden = false;
        });
      return;
    }
    if (t && t.id === 'requestCheckBtn') { checkOpRequest(); return; }
    if (t && t.id === 'requestCancelBtn') {
      setOpRequest(null);
      el('enrollErr').hidden = true;
      showEnroll();
      return;
    }
    if (t && t.id === 'bootstrapToggle') {
      var box = el('bootstrapBox');
      box.hidden = !box.hidden;
      t.textContent = box.hidden ? 'Use the owner secret instead' : 'Hide';
      return;
    }
    if (t && t.id === 'showSecretBtn') {
      var si = el('secretInput');
      var showing = si.type === 'text';
      si.type = showing ? 'password' : 'text';
      t.textContent = showing ? 'Show what I typed' : 'Hide it again';
      return;
    }
    if (t && t.id === 'forgetLink') {
      e.preventDefault();
      forgetDevice();
      location.reload();
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    if (document.activeElement && document.activeElement.id === 'pinInput') el('pinBtn').click();
    if (document.activeElement && document.activeElement.id === 'newPin') el('enrollBtn').click();
  });

  el('lockBtn').addEventListener('click', function () {
    state.token = '';
    location.reload();
  });

  /* MORE is a place you go, not a mode you are in. It sits in the header, above
     the safe-area inset, so the four operating tabs keep the whole bottom bar. */
  /* ALERTS ON / OFF, one tap from anywhere (notify-lyle-1): the Notifications screen. */
  el('alertsBtn').addEventListener('click', function () {
    closeBarMenu();
    state.screen = state.screen === 'more:notifs' ? 'today' : 'more:notifs';
    render();
  });

  el('moreBtn').addEventListener('click', function () {
    closeBarMenu();
    state.screen = (state.screen === 'more' || String(state.screen).indexOf('more:') === 0)
      ? 'today' : 'more';
    render();
  });

  /* THE HEADER IS A BACK BUTTON AND ONE MENU (owner-review-train-3, owner 2026-10-08: "alerts off, lock and
     the name in the header: one button in the corner, maybe just a back button"). Who is signed in, whether
     this phone buzzes, MORE and LOCK are in the menu; the back button is there on every screen that is not
     TODAY, and on the TODAY page that lists the rest. */
  function backTarget() {
    var s = state.screen;
    if (state.locked || !state.token) return null;
    if (s === 'today') return state.todayPage === 'more' ? 'lead' : null;
    if ((s === 'routes' || s === 'saturday') && state.dayView === 'review') return 'day';
    if (s && String(s).indexOf('more:') === 0) return 'more';
    if (s === 'paid') return 'money';
    return 'today';
  }
  function paintHeaderChrome() {
    var b = el('backBtn');
    if (b) b.hidden = !backTarget();
  }
  function closeBarMenu() {
    var m = el('barMenu'), mb = el('menuBtn');
    if (m) m.hidden = true;
    if (mb) mb.setAttribute('aria-expanded', 'false');
  }
  el('menuBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    var m = el('barMenu'); if (!m) return;
    var open = m.hidden;
    m.hidden = !open;
    el('menuBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  document.addEventListener('click', function (e) {
    var m = el('barMenu');
    if (!m || m.hidden) return;
    if (e.target && e.target.closest && (e.target.closest('#barMenu') || e.target.closest('#menuBtn'))) {
      /* a choice made in the menu closes it */
      if (e.target.closest('#barMenu button')) closeBarMenu();
      return;
    }
    closeBarMenu();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeBarMenu(); });
  el('backBtn').addEventListener('click', function () {
    var t = backTarget();
    if (t === 'lead') { setTodayPage('lead'); return; }
    if (t === 'day') { state.dayView = 'workspace'; state.editRoute = false; render(); window.scrollTo(0, 0); return; }
    if (!t) return;
    state.screen = t;
    render();
    window.scrollTo(0, 0);
  });

  /* ---------- screens ---------- */

  /* TODAY KEEPS ITSELF CURRENT AFTER A CHANGE (DP1).
   *
   * The defect: a staffing answer, an order edit, cash counted in, hours entered — each saved, each
   * sheet closed, and TODAY went on saying what it said before ("NEED 1 DRIVER · ASK LUKE") until
   * somebody thought to tap the Today tab. Nothing polled and nothing re-read.
   *
   * The rule is deterministic, not a timer: every write that reaches the server bumps a counter
   * (api() above). TODAY remembers which counter its answer reflects. When a write lands while
   * TODAY is the screen and nothing is open over it, or when the sheet or panel that was open
   * closes, TODAY re-reads — quietly: what is on the screen stays until the new answer is there,
   * then it is replaced. Nothing is cached, so there is nothing to invalidate; the server's answer
   * is always the one shown. */
  var writeGen = 0, todayLoadedGen = -1, todayAskedGen = -1, todaySeq = 0;
  function overlayOpen() {
    return !!document.querySelector('body > .sheet-backdrop, body > .float-panel');
  }
  function todayIsStale() {
    /* A read already on its way for this change counts: one change, one re-read. */
    return state.screen === 'today' && !!state.token && !state.locked && Math.max(todayLoadedGen, todayAskedGen) < writeGen;
  }
  function maybeRefreshToday() {
    if (!todayIsStale() || overlayOpen()) return false;
    state.todayAutoRefreshes = (state.todayAutoRefreshes || 0) + 1;
    renderToday({ quiet: true });
    return true;
  }
  function noteWrite() {
    writeGen += 1;
    state.todayPendingTries = 0;
    /* After the caller's own .then has run: a handler that repaints TODAY itself is not asked twice. */
    setTimeout(maybeRefreshToday, 60);
  }
  window.__hsfTodayFreshness = function () {
    return { write_gen: writeGen, today_gen: todayLoadedGen, refreshes: state.todayAutoRefreshes || 0 };
  };

  /* A NEW SCREEN OPENS AT ITS TOP (tab-scroll-top-1, 5.0H.106.3). Every screen paints into the
     same document, so the window's scroll offset used to carry over: at 320px, Drivers & trucks ->
     Money landed 3,602 px down with no title in sight (SCROLL_CAPTURE_2026-10-07 section 4). When
     the screen changes, the window goes to 0 BEFORE the new screen paints, so anything that
     deliberately places the page afterwards still wins: a TODAY card target (focusAskedCard), the
     Customer messages' reorder landing and its own list-position restore (msgLand / msgqKeepY, run
     after its load), the day view's quiet-refresh restore, scrollIntoView
     inside a screen. A re-render of the SAME screen is untouched, and the first paint after load is
     untouched. Sheets are their own scroll container and never change state.screen. Nothing here
     remembers where a screen was left (owner decision, Q4). */
  var paintedScreen = null;
  /* Referred by <Kid> (owner, 10/8: "there needs to be some sticker. We can't forget that."; 10/8 evening: plain, not purple)

     One small map of every open order a driver referred, read from /api/operator/referrals and shown as a
     sticker wherever the order appears. The sticker is the whole point: a referral that is easy to miss is
     one that gets forgotten. */
  var referrals = {}, referralsAt = 0, referralsBusy = false;
  function refBadge(orderId) {
    var r = orderId ? referrals[orderId] : null;
    return r ? '<span class="ref-sticker">Referred by ' + esc(String(r.first_name || r.driver_name || '')) + '</span>' : '';
  }
  function refreshReferrals(force) {
    if (referralsBusy || !state.token) return null;
    if (!force && Date.now() - referralsAt < 20000) return null;
    referralsBusy = true;
    return api('/operator/referrals').then(function (d) {
      var next = {};
      ((d && d.referrals) || []).forEach(function (r) { next[r.order_id] = r; });
      var changed = JSON.stringify(next) !== JSON.stringify(referrals);
      referrals = next; referralsAt = Date.now(); referralsBusy = false;
      if (changed) render();
    }).catch(function () { referralsBusy = false; referralsAt = Date.now(); });
  }

  function render() {
    refreshReferrals(false);
    /* #reorders IS AN ALIAS (customer-messaging-2). 5.0H.106.1 had a 'reorders' screen of its own, and
       a phone may still have it stored as its last screen: it opens the reorder rows of Customer
       messages, where reorders live now. Mapped BEFORE the screen-changed check below, so the alias
       is judged as the screen it really paints ('messages'). */
    if (state.screen === 'reorders') { state.screen = 'messages'; state.msgFilter = 'REORDER'; state.msgLand = 'REORDER'; }
    var from = paintedScreen;
    closeBarMenu();
    if (from !== null && from !== state.screen) {
      if (state.screen === 'today') state.todayPage = 'lead';
      window.scrollTo(0, 0);
      state.screenTopResets = (state.screenTopResets || 0) + 1;
    }
    var out = renderScreen();
    paintedScreen = state.screen;
    paintAlertNote();
    runAlertAfterRender();
    return out;
  }
  window.__hsfScreenTopResets = function () { return state.screenTopResets || 0; };

  function renderScreen() {
    paintHeaderChrome();
    /* The day view is reached FROM Today, so while it is open Today stays lit.
       A tab bar with nothing lit reads as "you are lost". */
    var lit = (state.screen === 'routes' || state.screen === 'saturday' || state.screen === 'activity' ||
               state.screen === 'messages')
      ? 'today' : (state.screen === 'paid' ? 'money' : state.screen);
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.classList.toggle('tab--on', t.getAttribute('data-screen') === lit);
    });
    var inMore = state.screen === 'more' || String(state.screen).indexOf('more:') === 0;
    var mb = el('moreBtn');
    if (mb) {
      mb.classList.toggle('btn--dark', inMore);
      mb.textContent = inMore ? 'Done' : 'More';
    }
    saveUi();
    if (state.screen === 'today') return renderToday();
    if (state.screen === 'orders') return renderOrders();
    /* 'saturday' is still accepted so a phone with the old tab stored in local
       UI state lands somewhere sensible instead of nowhere. HSF delivers on
       days other than Saturday; the section is ROUTES and the date is a control
       inside it. */
    if (state.screen === 'routes' || state.screen === 'saturday') return renderRoutes();
    if (state.screen === 'money') return renderMoney();
    if (state.screen === 'problems') return renderProblems();
    if (state.screen === 'activity') return renderActivity();
    if (state.screen === 'now') return renderNow();
    if (state.screen === 'paid') return renderPaid();
    if (state.screen === 'messages') return renderMessages();
    if (state.screen && state.screen.indexOf('more:') === 0) {
      var out = renderMoreSub(state.screen.slice(5));
      measureChrome();
      return out;
    }
    var more = renderMore();
    measureChrome();
    return more;
  }

  /* The bar's real height, after every paint and whenever the text size, the
     orientation or the keyboard changes it. */
  window.addEventListener('resize', function () { measureChrome(); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () { measureChrome(); });
  }

  /* A hook for the geometry suite, and for nothing else. It returns numbers
     about this screen — no token, no customer, no order. */
  window.__hsfDisplayInfo = function () { return displayInfo(); };

  window.addEventListener('online', function () {
    state.online = true;
    if (!state.token) return;
    if (dayOnScreen()) autoRefreshDay('the phone reconnected'); else render();
  });

  /* THE DAY KEEPS ITSELF CURRENT (5.0H.85). Lyle should not have to know when
     to press Refresh. When the app comes back into view, or the phone gets its
     connection back, the day screen reloads its two answers quietly. Never while
     a sheet is open or a field has the keyboard (that is somebody in the middle
     of something), never more than once every 20 seconds, and the scroll
     position is put back if the repaint moved it. No polling. */
  var lastAutoRefreshAt = 0;
  /* When Lyle last touched, scrolled or typed. A refresh may only put the page
     back if it moved by itself (a repaint that briefly shortened the page), never
     if Lyle moved it: restoring against a finger is exactly the shaky scroll the
     field recording showed. Passive listeners, so scrolling is never delayed. */
  var lastUserInputAt = 0;
  ['touchstart', 'touchmove', 'wheel', 'pointerdown', 'keydown'].forEach(function (evt) {
    window.addEventListener(evt, function () { lastUserInputAt = Date.now(); }, { passive: true, capture: true });
  });
  function dayOnScreen() {
    return !!el('planRegion') || !!el('reviewRoutes');
  }
  function autoRefreshDay(why) {
    if (!state.token || !dayOnScreen()) return false;
    if (document.getElementById('opSheet')) return false;
    var a = document.activeElement;
    if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return false;
    if (Date.now() - lastAutoRefreshAt < 20000) return false;
    lastAutoRefreshAt = Date.now();
    state.autoRefreshCount = (state.autoRefreshCount || 0) + 1;
    var y = window.scrollY, startedAt = Date.now();
    refreshDay(why);
    setTimeout(function () {
      var touchedSince = lastUserInputAt >= startedAt;
      var pushedUp = window.scrollY < y - 2;
      var roomToGoBack = document.documentElement.scrollHeight >= y + window.innerHeight;
      if (!touchedSince && pushedUp && roomToGoBack) window.scrollTo(0, y);
    }, 1500);
    return true;
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') autoRefreshDay('came back to the app');
  });
  window.__hsfAutoRefresh = function (why) { lastAutoRefreshAt = 0; return autoRefreshDay(why || 'test'); };
  window.addEventListener('offline', function () { state.online = false; if (state.token) render(); });

  document.getElementById('tabs').addEventListener('click', function (e) {
    /* A tab tap while locked does nothing at all — not even a screen change
       that would call render() and wipe the auth card out of the DOM. */
    if (state.locked) return;
    var t = e.target.closest('[data-screen]');
    if (!t) return;
    var next = t.getAttribute('data-screen');
    /* MONEY FROM TODAY OPENS ON THE DAY TODAY IS CLOSING (DP1). */
    if (next === 'money' && state.screen !== 'money') state.moneyDate = state.screen === 'today' ? closingDayFromToday() : null;
    /* NOW from the tab is always today, all drivers (ops-lane-1). */
    if (next === 'now') { state.nowDate = null; state.nowDriver = null; }
    if (next === 'today') state.todayPage = 'lead';
    state.screen = next;
    render();
  });

  /* Same rule as functions/_lib/roles.mjs: a missing role means DRIVER, because
     every row written before roles existed is a delivery driver. */
  function drivesRole(r) {
    var role = String((r && r.role) || '').toUpperCase();
    return role === '' || role === 'DRIVER' || role === 'BOTH';
  }
  function roleLabel(r) {
    var role = String((r && r.role) || '').toUpperCase();
    if (role === 'SPLITTER') return 'SPLITTER';
    if (role === 'BOTH') return 'SPLITTER + DRIVER';
    return 'DRIVER';
  }

  function statusPill(s) {
    var cls = s === 'NEW' ? 'pill--new' : (s === 'ASSIGNED' ? 'pill--assigned' : '');
    return '<span class="pill ' + cls + '">' + esc(s) + '</span>';
  }

  function orderCard(o, opts) {
    opts = opts || {};
    /* A PREFERENCE AND A PROMISE ARE DIFFERENT THINGS AND MUST LOOK IT
       (5.0H.22, Part 6).

       This joined them with a bullet — "AFTERNOON · before 11" — so the one
       HSF merely hopes to hit and the one it agreed to on the phone read as a
       single blur. They have completely different consequences: missing a
       preference is worth a text message; missing a promise stops the whole
       day being sent. */
    /* The same defect this file had on the Orders row, fixed the same way and
       for the same reason. See timingPillHtml. */
    var timing = timingSays(o);
    return '' +
      '<div class="ordercard' + (opts.selected ? ' sel' : '') + '"' +
        (opts.selectable ? ' data-pick="' + esc(o.id) + '"' : '') +
        (opts.selectable ? ' style="cursor:pointer"' : '') + '>' +
        '<div class="ordercard-head">' +
          '<strong>' + esc(o.customer_name) + '</strong>' +
          statusPill(o.order_status) + refBadge(o.id) +
          (o.needs_review ? '<span class="pill pill--warn">DUPLICATE REVIEW</span>' : '') +
          (o.source_count > 1 ? '<span class="pill">' + o.source_count + ' SOURCES</span>' : '') +
          (!o.address ? '<span class="pill pill--bad">NO ADDRESS</span>' : '') +
          (o.no_package ? '<span class="pill pill--bad" data-no-package>NO PACKAGE CHOSEN</span>' : '') +
        '</div>' +
        '<p class="sub">' + esc([o.package || (o.no_package ? 'NO PACKAGE CHOSEN' : 'PACKAGE?'), o.service || 'SERVICE?'].join(' · ')) +
          (o.amount_due_display ? ' · $' + esc(o.amount_due_display) : '') + '</p>' +
        (timing ? '<p class="sub">Requested: ' + esc(timing) + '</p>' : '') +
        '<p class="sub">' + esc(o.address || '—') + '</p>' +
        '<details class="det"><summary>DETAILS</summary><dl>' +
          '<dt>Phone</dt><dd>' + esc(o.phone || '—') + '</dd>' +
          '<dt>Expected home</dt><dd>' + esc(o.expected_home || '—') + '</dd>' +
          '<dt>Review status</dt><dd>' + esc(o.review_status || '—') + '</dd>' +
          '<dt>Placement / access</dt><dd>' + esc(o.placement_access || '—') + '</dd>' +
          '<dt>Notes</dt><dd>' + esc(o.notes || '—') + '</dd>' +
          '<dt>Order id</dt><dd><code>' + esc(o.id) + '</code></dd>' +
        '</dl>' +
        '</details>' +
        ackBlock(o) +
      '</div>';
  }

  /* ONE acknowledgment block, rendered by every screen that lists an order.

     Until 5.0H.5 this markup lived inside orderCard(), which only the ROUTES
     "unassigned" list calls — so the ORDERS screen, where a person actually goes
     looking for an order, showed no acknowledgment button and no evidence that
     one had ever been sent. The static contract test passed the whole time
     because the strings were in the file. A renderer nothing calls is not a
     feature, which is the same lesson the approve button taught in 5.0H.4.

     It also no longer says "Acknowledged" merely because an order has moved on
     from NEW. Evidence means a record, or it means nothing. */
  function ackBlock(o) {
    var ack = o.acknowledgment || {};
    if (ack.sent) {
      /* The whole record, visibly: when, who, HOW (the channel — sent_display
         already names a non-SMS channel itself), and the exact words. Evidence
         a screenshot can carry. */
      return '<p class="statusline okline">' +
        esc(ack.sent_display || 'Acknowledged') +
        (ack.channel === 'SMS' ? ' \u00b7 SMS' : '') +
        (ack.sent_body ? '<br><span class="sub">\u201c' + esc(ack.sent_body) + '\u201d</span>' : '') +
        '</p>';
    }
    if (String(o.order_status || '').toUpperCase() !== 'NEW') return '';
    /* NO PLAIN THANK-YOU FOR AN ORDER WITH NO PACKAGE (intake-no-package-1): there is nothing to confirm
       yet. The TODAY card asks the customer what they want; this order is not a normal order. */
    if (o.no_package) {
      return '<p class="statusline errline" data-no-package-ack style="margin-top:8px"><strong>NO PACKAGE CHOSEN</strong>' +
        '<br><span class="sub">There is nothing to confirm yet. Ask what they want (TODAY has the text), ' +
        'then add the package or the custom line here.</span></p>';
    }
    return '<div style="margin-top:8px">' +
      (o.phone_ok === false
        ? '<span class="pill pill--bad">PHONE NEEDED</span> ' +
          '<span class="sub">No number, so there is nothing to send. Add one, or use ' +
          'ALREADY HANDLED on TODAY.</span>'
        : btnHtml('ACKNOWLEDGE ORDER', 'ack', o.id, 'btn--primary btn--sm')) +
      /* No explanation under it (owner 2026-10-08, "lumpy, maybe not needed"): the button says what it does and the draft opens for a read. */
      '</div>';
  }

  /* ---------- TODAY: the default home ---------- */

  var SEV_CLASS = { CRITICAL: 'pill--bad', HARD: 'pill--warn', WARN: 'pill--warn', INFO: '' };

  /* ---------------------------------------------------------------------------
     TODAY — one question: WHAT NEEDS HARLAN RIGHT NOW?

     What this screen used to do was prove it was busy. It showed a routes
     table on a day with no routes, a money panel on a day with no money moving,
     and a "quick actions" strip of four buttons, three of which were shortcuts
     to other screens. On a normal Saturday morning — which is most Saturday
     mornings — every one of those was noise wrapped around the word "nothing".

     Now there are exactly two states. Caught up, which says so and shows the
     day. Or a list of things that need a person, each of which says WHO, WHAT
     happened, WHY it matters, and offers ONE obvious action.

     Normal work stays quiet. A delivery that goes fine produces nothing here.
     --------------------------------------------------------------------------- */

  var SAT_STAGE_HELP = {
    WHOS_DRIVING: 'Ask the drivers who can make it. Nothing else can happen until somebody can drive.',
    PLAN: 'The app works out who takes which customers, in what order, and when the trucks come back to the barn.',
    REVIEW_SEND: 'Look it over and change anything you want. Nothing reaches a driver until you send it.',
    WITH_DRIVERS: 'The drivers have it on their phones. You will hear from this screen only if something needs you.',
    CLOSE_MONEY: 'Everyone has been delivered. The last job is making sure the money came in.',
    DONE: 'Delivered and paid.'
  };

  function satDateWords(iso) {
    var dt = new Date(iso + 'T12:00:00');
    if (isNaN(dt)) return iso;
    return dt.toLocaleDateString(undefined,
      { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
  }

  /* ============================================================
     ONE SELECTED DAY (5.0H.56 continuation, Item 1)
     ============================================================

     The screen showed WHO CAN DRIVE SATURDAY, SEPTEMBER 5? above a route date
     field reading 02/24/2029. Both were drawn from `state.routeDate`, and both
     were right when they were drawn — they were just drawn at different times,
     because FOUR different places set the date and each one refreshed a
     different subset of the screen:

       the initial state          nextSaturday()
       the restored session       whatever localStorage remembered
       the date field             its own change handler
       the Saturday stage button  sat.date, with no repaint of anything

     That last one is how the contradiction got out. Tapping WHO'S DRIVING on
     the Today card set the date and navigated; the heading was rendered from
     the new date, and then a slower in-flight response painted the day that was
     selected before the tap. Nothing was broken in any single function.

     SO THE DATE NOW HAS ONE WRITER AND ONE FAN-OUT. Everything that changes the
     day goes through `setRouteDate`, which updates the state, the stored
     session, the date field and every dependent surface in one motion. Nothing
     else assigns `state.routeDate`.

     AND EVERY SURFACE SAYS WHICH DAY IT IS SHOWING. Each date-dependent card
     is stamped `data-for-date` as it is painted. That turns "is anything on
     this screen stale?" from a question needing one test per card — which is
     how a stale heading survived several passes of tests that all passed —
     into a single sweep that a new card cannot escape by being forgotten:
     `dateTruth()` reports any card whose stamp disagrees with the selection. */

  /* THE CARDS THAT ARE ABOUT A PARTICULAR DAY, and the loader that owns each.
     A card listed here and never stamped is a bug this file can find. */
  var DAY_SURFACES = [
    { sel: '#availRegion',  owner: 'board' },
    { sel: '#planRegion',   owner: 'plan' },
    { sel: '#attnRegion',   owner: 'plan' },
    { sel: '#reviewRoutes', owner: 'plan' }
  ];

  /* Stamp a card with the day its contents are about. Called by each painter
     with the date that was current WHEN THE REQUEST WENT OUT, never with
     `state.routeDate` — a late response must stamp the day it actually
     describes, so that a stale paint is visible rather than self-certifying. */
  function stampDate(sel, iso) {
    var n = document.querySelector(sel);
    if (n) n.setAttribute('data-for-date', iso || '');
  }

  /* Any card whose contents are about a different day than the one selected.
     Empty means the screen agrees with itself. */
  function dateTruth() {
    var want = state.routeDate, bad = [];
    for (var i = 0; i < DAY_SURFACES.length; i++) {
      var s = DAY_SURFACES[i];
      var n = document.querySelector(s.sel);
      if (!n || n.hidden) continue;
      var got = n.getAttribute('data-for-date');
      if (got !== want) bad.push({ card: s.sel, owner: s.owner, showing: got, selected: want });
    }
    var input = el('routeDate');
    if (input && input.value !== want) {
      bad.push({ card: '#routeDate', owner: 'input', showing: input.value, selected: want });
    }
    return bad;
  }

  /* A READ-ONLY DIAGNOSTIC, DELIBERATELY REACHABLE.

     `dateTruth()` is the sweep that decides whether this screen agrees with
     itself, so the regression suite must be able to ask it the same question
     the app does. Re-implementing the sweep inside the test would mean a new
     card could be added to DAY_SURFACES and the test would never know to check
     it — which is precisely how a stale heading survived several passes of
     tests that all passed.

     It exposes no data: it returns card selectors and two dates that are
     already rendered on the page. No token, no customer, no state. */
  window.__hsfDateTruth = function () { return dateTruth(); };

  /* THE ONLY WRITER. Everything that changes which Saturday is on the screen
     calls this — the date field, the stage buttons, session restore, a deep
     link. It is safe to call with the day already selected; `force` reloads
     anyway, which is what Refresh wants. */
  function setRouteDate(iso, why, force) {
    var next = String(iso || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return false;
    var changed = next !== state.routeDate;
    if (!changed && !force) return false;
    state.routeDate = next;
    saveUi();

    /* The field is part of the answer, not a separate opinion of it. When the
       date changed from somewhere other than the field — a stage button, a
       restored session — the field used to keep showing the old day. */
    var input = el('routeDate');
    if (input && input.value !== next) input.value = next;

    /* Every heading that names the day, immediately — before any request comes
       back. A heading that waits for a response is a heading that names the
       wrong day for as long as the network takes. */
    paintDayHeadings();

    if (changed) {
      /* Contents belonging to the old day are not evidence about the new one.
         Blanking beats leaving last week's numbers under this week's heading,
         which is the same contradiction in a different place. */
      for (var i = 0; i < DAY_SURFACES.length; i++) stampDate(DAY_SURFACES[i].sel, '');
      state.board = null; state.boardDate = null; state.plan = null;
      state.planEnvelope = null; state.planDate = null; state.lastEdit = null; state.openStop = null;
    }
    refreshDay(why || 'date changed');
    return true;
  }

  /* Every heading on the day screen that names the day. One function, so a new
     heading is added in one place and cannot be the one that gets forgotten. */
  function paintDayHeadings() {
    var words = satDateWords(state.routeDate);
    var set = function (id, text) { var n = el(id); if (n) n.textContent = text; };
    set('dayTitle', words);
    set('reviewTitle', words);
  }

  /* THE WHOLE DAY, RELOADED TOGETHER. Nothing may reload a subset: a screen
     where the plan is Saturday's and the money is last week's is exactly the
     defect this section exists to remove. */
  function refreshDay(why) {
    state.dayRefreshReason = why || '';
    /* The plan and the roster are asked for at once. The map is asked for when the plan has landed: its answer is built
       from that same plan on the server, so asking at the same moment made the server work the day out twice. */
    var planDone = loadPlan(); loadBoard();
    if (state.showMap && el('mapCard')) {
      Promise.resolve(planDone).then(function () { if (state.showMap && el('mapCard')) loadMap(); });
    }
  }

  /* THE OTHER LEGITIMATE WAY THE DAY CHANGES: a caller that is about to
     re-render the whole screen anyway, so it needs the new date in place
     BEFORE the render rather than a fan-out afterwards. It still goes through
     one validated door, and still drops the previous day's cached answers —
     which is the part that was missing and let one day's board survive into
     another day's screen. */
  function adoptRouteDate(iso) {
    var next = String(iso || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return false;
    if (next === state.routeDate) return false;
    state.routeDate = next;
    saveUi();
    state.board = null; state.boardDate = null;
    state.plan = null; state.planEnvelope = null; state.map = null;
    return true;
  }

  /* THE DAY, AS ONE CARD WITH ONE BUTTON.

     Harlan should not have to know that planning and assigning and approving are
     separate operations underneath. He should know which of five things is true
     and what the next thing to tap is. */
  /* WHAT EACH DRIVER IS DOING, ONE ROW EACH (5.0H.58, Phase 4).

     TODAY had every piece of this and rendered none of it. The route list, the
     live projection and the route-delivery receipt each lived somewhere else,
     so answering "what is Conrad doing right now" meant leaving this screen
     for ROUTES and reading three things.

     Only what changes a decision is in a row: the name, the truthful state
     (from the server since Phase 3, not from what a phone told itself), the
     next customer, lateness worth acting on, and the one route-version fact
     that means Harlan has to pick up a phone. */
  function driverRowsHtml(sat) {
    var rows = (sat && sat.drivers) || [];
    if (!rows.length) return '';
    return '<section class="card card--drivers"><h2>Drivers</h2>' +
      rows.map(function (r) {
        var late = r.late_minutes
          ? '<span class="drow-late">' + esc(String(r.late_minutes)) + ' min behind</span>' : '';
        var next = r.next_customer
          ? '<span class="drow-next">Next: ' + esc(r.next_customer) +
            (r.next_eta ? ' \u00b7 ' + esc(r.next_eta) : '') + '</span>'
          : '';
        var call = r.version_receipt
          ? '<p class="drow-call"><strong>' + esc(r.version_receipt) + '</strong></p>' : '';
        return '<div class="drow' + (r.working ? ' drow--out' : '') + '">' +
            '<div class="drow-top">' +
              '<span class="drow-who">' + esc(r.driver_name) + '</span>' +
              '<span class="drow-state">' + esc(r.says || '') + '</span>' +
            '</div>' +
            '<div class="drow-sub">' +
              '<span class="drow-done">' + esc(String(r.completed)) + ' of ' +
                esc(String(r.stops)) + ' done</span>' +
              next + late +
            '</div>' +
            call +
          '</div>';
      }).join('') +
    '</section>';
  }

  /* CAN EACH DRIVER LEAVE THE BARN WITH NO SIGNAL? (FR1)

     On 2026-09-25 Lowell's route had never reached his phone and nobody could
     see it; Conrad's phone said NOT READY and was fine. One row per driver on
     an approved route, three short facts, and for anything not ready ONE
     sentence Lyle can act on by texting. The judgement is the server's
     (phoneStateForDriver); this only says it. No buttons: the fix is a text
     from Lyle's own phone, and the screen's one primary action stays where
     it is. */
  function phoneRowsHtml(sat) {
    var rows = (sat && sat.phone_readiness) || [];
    if (!rows.length) return '';
    var waiting = rows.filter(function (p) { return !p.ready; }).length;
    return '<section class="card card--phones"><h2>Driver phones</h2>' +
      '<p class="sub">' + (waiting
        ? (waiting === 1 ? 'One phone is' : waiting + ' phones are') +
          ' not ready to leave the barn with no signal.'
        : 'Every phone can leave the barn with no signal.') + '</p>' +
      rows.map(function (p) {
        return '<div class="prow' + (p.ready ? ' prow--ready' : ' prow--not') + '"' +
            ' data-driver-id="' + esc(p.driver_id || '') + '"' +
            ' data-phone-state="' + esc(p.state || '') + '">' +
            '<p class="prow-facts">' +
              '<strong class="prow-who">' + esc(p.driver_name || 'Driver') + '</strong>' +
              '<span class="prow-f">ROUTE: ' + esc(p.route_line || '') + '</span>' +
              '<span class="prow-f">OFFLINE: ' + esc(p.offline_line || '') + '</span>' +
              '<span class="prow-f">PHONE: ' + esc(p.phone_line || '') + '</span>' +
            '</p>' +
            (p.action ? '<p class="prow-do">' +
              esc(p.action).replace(/Wi-Fi/g, '<span class="prow-nw">Wi-Fi</span>') + '</p>' : '') +
            (p.note ? '<p class="prow-note">' + esc(p.note) + '</p>' : '') +
          '</div>';
      }).join('') +
    '</section>';
  }

  /* THE DIAGNOSTICS, BEHIND A TAP (5.0H.58, Phase 4).

     Three metric boxes, an estimate paragraph and a stage explanation stood
     between Harlan and the route. None of them is wrong; none of them is what
     he opened the app for. They are one <details> now, closed, and the day is
     still one tap away. */
  function dayDetailHtml(sat) {
    var figure = function (v, l) {
      return '<div class="satfig"><div class="satfig-v">' + esc(String(v)) + '</div>' +
        '<div class="satfig-l">' + esc(l) + '</div></div>';
    };
    var out = sat.lifecycle === 'RUNNING' || sat.lifecycle === 'SENT' ||
              sat.lifecycle === 'CLOSEOUT' || sat.lifecycle === 'COMPLETE';
    return '<details class="daydetail"><summary>SEE FULL DAY</summary>' +
      '<div class="satfigs">' +
        /* DELIVERIES, NOT ORDERS (5.0H.74). A free make-good is a delivery
           somebody has to make, and calling the day "3 orders" because one of
           them is free is how the owner and the app came to disagree about
           what Saturday looked like. */
        figure(sat.deliveries !== undefined ? sat.deliveries : sat.orders,
               (sat.deliveries !== undefined ? sat.deliveries : sat.orders) === 1
                 ? 'delivery' : 'deliveries') +
        figure(sat.booked_display, 'booked') +
        (out ? figure(sat.routes, sat.routes === 1 ? 'driver out' : 'drivers out')
             : figure(sat.drivers_available,
                 sat.drivers_available === 1 ? 'driver can go' : 'drivers can go')) +
      '</div>' +
      (Number(sat.make_goods) > 0
        ? '<p class="sub">' + esc(sat.sales) +
            (Number(sat.sales) === 1 ? ' paid order' : ' paid orders') + ' and ' +
            esc(sat.make_goods) +
            (Number(sat.make_goods) === 1 ? ' make-good' : ' make-goods') +
            '. The make-' + (Number(sat.make_goods) === 1 ? 'good is' : 'goods are') +
            ' real deliveries at no charge, which is why the money is lower than ' +
            'the number of stops.</p>'
        : '') +
      '<p class="sub">' + esc(SAT_STAGE_HELP[sat.stage] || '') + '</p>' +
      liveProgressHtml(sat.live_progress) +
    '</details>';
  }

  /* WHAT DO I DO NOW? (5.0H.78)
   *
   * The stage card says where Saturday is in its life. This says whether
   * anything is stopping it and what the one next action is. It goes first,
   * and it is the only thing on the card carrying a primary button, because a
   * screen with three equally strong buttons is a screen that has not decided
   * anything on the reader's behalf.
   *
   * Warnings sit under the action in small text. A warning is worth knowing and
   * is never worth a button — the moment an unobserved truck capacity looks as
   * urgent as a driver who cannot finish, both stop being read. */
  function preflightHtml(pf) {
    if (!pf || !pf.state || pf.state === 'NOTHING_BOOKED') return '';
    var blocked = (pf.blockers || []).length > 0;
    /* ITS OWN CLASS, NOT `card--stage` (5.0H.78).

       The first version reused the day card's class, so every selector that
       grabs the first `.card--stage` — and several suites do — found this one
       instead and reported NO_STAGE_CARD. A new card that answers a different
       question is a different card. */
    return '<section class="card card--preflight' + (blocked ? ' card--danger' : '') + '">' +
      '<h2>' + esc(pf.headline) + '</h2>' +
      (pf.detail ? '<p class="stage-when">' + esc(pf.detail) + '</p>' : '') +
      (pf.primary_action
        ? '<button type="button" class="btn btn--primary btn--big" data-act="' +
            esc(pf.primary_action.act) + '"' +
            (pf.primary_action.id ? ' data-id="' + esc(pf.primary_action.id) + '"' : '') +
            /* THE DAY IT IS ABOUT (5.0H.79G). Without it, go-routes opened
               whichever day ROUTES last showed. */
            (pf.primary_action.date ? ' data-date="' + esc(pf.primary_action.date) + '"' : '') +
            (pf.primary_action.until ? ' data-until="' + esc(pf.primary_action.until) + '"' : '') +
          '>' + esc(pf.primary_action.label) + '</button>'
        : '') +
      /* THE OTHER THINGS SATURDAY NEEDS (5.0H.79G), said in order. Only the
         first has a button. */
      (pf.things || []).slice(1).map(function (x) {
        return '<p class="sub">Then: ' + esc(x.says) + '</p>'; }).join('') +
      (pf.blockers || []).slice(1).map(function (b) {
        return '<p class="sub">' + esc(b.says) + '</p>'; }).join('') +
      (pf.warnings || []).map(function (w) {
        return '<p class="sub">' + esc(w.says) + '</p>'; }).join('') +
      /* THE TEXTS ARE DONE, SAID OUT LOUD (CUSTOMER PROMISE 2). Waiting and ready are already in the
         sentence above; a finished Friday says so rather than going quiet about the customers. */
      (pf.customer_messages && pf.customer_messages.state === 'SENT'
        ? '<p class="sub">' + esc(pf.customer_messages.says) + '</p>' : '') +
    '</section>';
  }

  /* ONE DAY CARD: ONE STAGE, ONE CONCERN, ONE ACTION (OS1-C).
   *
   * The server decides the day, the stage and the button (functions/_lib/day-cycle.mjs); this
   * only draws it. Its own class, `card--cycle`, so nothing that grabs the first `.card--stage`
   * or `.card--preflight` finds it instead. When the stage belongs to the other person there is
   * no button, and the sentence already says who it is waiting on. The day-level cards the server
   * folded under it sit behind one tap, their buttons demoted so the card's action stays the one
   * primary on the screen. */
  var CYCLE_TOTAL = 13;
  /* THE DELIVERY MORNING FROM THE PLAN (owner-review-train-3): who comes first, who reloads, who leaves when,
     who returns when, in the sent plan's own words. On TODAY under the day card (full or one line). */
  function cyclePlanHtml(c) {
    if (!c || !c.plan_today || !c.plan_today.length) return '';
    return '<ul class="cycle-plan" data-cycle-plan><li class="cycle-plan-first">First at the barn: <strong>' + esc(c.plan_today[0].first_name) +
      '</strong>' + (c.plan_today[0].barn_at ? ' ' + esc(c.plan_today[0].barn_at) : '') + '</li>' +
      c.plan_today.map(function (l) {
        return '<li data-driver="' + esc(l.driver_id) + '"><strong>' + esc(l.first_name) + '</strong> ' +
          (l.barn_at ? 'barn ' + esc(l.barn_at) : '') + (l.out_at ? ' \u00b7 out ' + esc(l.out_at) : '') +
          (l.reloads || []).map(function (r) { return ' \u00b7 reloads ' + esc(r.at || '?') + (r.place ? ' at ' + esc(r.place) : '') + (r.out_at ? ', out ' + esc(r.out_at) : ''); }).join('') +
          (l.back_at ? ' \u00b7 back ' + esc(l.back_at) : '') + '</li>';
      }).join('') + '</ul>';
  }
  /* REFERRED BY <KID> on the day card whenever the thing it asks about is a referred order. */
  var CYCLE_ORDER_ACTS = { 'order-edit': 1, 'fee-text-open': 1, 'distance-open': 1 };
  function cycleRefLine(c) {
    var oid = (c.concern && c.concern.order_id) || (c.action && CYCLE_ORDER_ACTS[c.action.act] ? c.action.id : null);
    return oid && referrals[oid] ? '<p class="ref-line">' + refBadge(oid) + '</p>' : '';
  }
  function cycleCardHtml(c, also, foldedHtml) {
    if (!c || !c.concern) return '';
    var a = c.action;
    var btn = a
      ? '<button type="button" class="btn btn--primary btn--big" data-main="1" data-act="' + esc(a.act) + '"' +
          (a.id ? ' data-id="' + esc(a.id) + '"' : '') +
          (a.mtype ? ' data-mtype="' + esc(a.mtype) + '"' : '') +
          (a.date ? ' data-date="' + esc(a.date) + '"' : '') +
          (a.driver ? ' data-driver="' + esc(a.driver) + '"' : '') +
          (a.act === 'stage-go' ? ' data-stage="' + esc(c.stage) + '"' : '') +
        '>' + esc(a.label) + '</button>'
      : '';
    var extra = '';
    /* ON THE ROAD OPENS NOW (ops-lane-1). With drivers out, the question behind that line is
       "where are they and what are they doing" — a quiet link, so the card keeps one primary. */
    if (c.concern && c.concern.code === 'ON_THE_ROAD') {
      extra += '<button type="button" class="linkbtn linkbtn--tap cycle-link" data-act="go-now" data-date="' +
        esc(c.date) + '">See what\u2019s going on now</button>';
    }
    /* THE FRIDAY FLOW (owner-review-train-3): while a day is being made ready the card walks five words, and
       each finished word is just a quieter dot. A day that is READY shrinks to one calm line. */
    var flow = c.flow || null;
    var quiet = !!(flow && flow.at === 4) && !a;
    var track = flow
      ? '<span class="cycle-flow" data-flow-at="' + flow.at + '" aria-hidden="true">' + flow.stages.map(function (w, i) {
          return '<i class="' + (i < flow.at ? 'is-done' : (i === flow.at ? 'is-now' : '')) + '"></i>'; }).join('') + '</span>'
      : '';
    var planToday = cyclePlanHtml(c);
    return '<section class="card card--cycle' + (c.terminal ? ' card--cycle-closed' : '') + (quiet ? ' card--cycle-quiet' : '') +
        (c.waiting_on ? ' card--cycle-waiting' : '') + '" data-stage="' + esc(c.stage) +
        (flow ? '" data-flow="' + esc(flow.words) : '') +
        '" data-date="' + esc(c.date) + '">' +
      '<p class="cycle-kicker"><span>' + esc(c.short) + ' · ' + esc(c.stage_words || '') + '</span>' +
        (c.terminal ? '' : (flow ? track + '<span class="cycle-prog">' + (flow.at + 1) + ' of 5</span>'
          : '<span class="cycle-prog">' + esc(String(c.progress || '')) + ' of ' + CYCLE_TOTAL + '</span>')) + '</p>' +
      '<h2 class="cycle-head">' + esc(c.concern.head || '') + '</h2>' +
      cycleRefLine(c) +
      (c.concern.says ? '<p class="cycle-says">' + esc(c.concern.says) + '</p>' : '') +
      planToday + btn + extra +
      (also ? '<p class="cycle-also">' + esc(also) + '</p>' : '') +
    '</section>' + cycleFoldedHtml(foldedHtml);
  }
  /* THE CARDS THE SERVER FOLDED UNDER THE DAY CARD (owner-review-train-3): they used to sit inside it behind
     "N more for this day", an expander on the one screen that was meant to show one thing. They are now their
     own cards after it, and the TODAY page lists them with the rest ("N more things"). */
  function cycleFoldedHtml(foldedHtml) {
    return foldedHtml && foldedHtml.length ? '<div class="card cycle-folded">' + foldedHtml.join('') + '</div>' : '';
  }
  /* A demoted button keeps its size and its place; only the emphasis moves (one primary action
     is styling, never removal). */
  function demotePrimary(html) {
    return String(html || '').replace(/\bbtn--primary\b/g, 'btn--quiet');
  }

  function saturdayStageHtml(sat) {
    if (!sat) return '';

    /* SIX DAYS, SIX SHAPES (5.0H.58, Phase 4).
     *
     * THE SCREENSHOT THAT CAUSED THIS. TODAY opened with a large status card,
     * three metric boxes, two paragraphs of estimate, a warning and a
     * navigation badge — and the route was below all of it. Every one of those
     * was added for a reason and none of them was the reason Harlan opened the
     * app.
     *
     * The fix is not more explaining. It is that a day in PREP and a day that
     * is RUNNING are not the same screen and should never have shared one. So
     * each lifecycle leads with the one thing that is true of it, offers the
     * one action that moves it on, and puts everything else behind SEE FULL
     * DAY.
     *
     * TODAY answers four questions and nothing else:
     *   what needs Harlan now      the one obligation below this
     *   is the day on track       the line at the top of this card
     *   what is each driver doing driverRowsHtml, one row each
     *   is any money unresolved   the CLOSEOUT lead, and the MONEY tab
     */
    if (sat.stage === 'NO_DELIVERIES') {
      return '<section class="card card--stage card--stage-quiet">' +
        '<p class="stage-when">' + esc(satDateWords(sat.date)) + '</p>' +
        '<p class="stage-state"><strong>Nothing booked</strong></p>' +
        /* AN ABSENCE OF ROWS IS NOT EVIDENCE THAT INTAKE IS HEALTHY (5.0H.71).
           This card said "Orders arrive on their own. This day fills itself
           in." while the card directly beneath it could say ORDER SYNC IS OFF —
           "New orders are not arriving on their own." Both on one screen, and
           only one of them true. The empty state now states the fact and lets
           the intake exception speak for intake. */
        '<p class="sub">No deliveries are booked for this Saturday yet.</p>' +
        '<button type="button" class="linkbtn linkbtn--tap" data-act="stage-go" ' +
          'data-stage="NO_DELIVERIES">Open this Saturday</button>' +
      '</section>';
    }

    /* THE LEAD. One sentence, and on a healthy running day it is the sentence
       the owner asked for by name. */
    var lead, sub = '';
    if (sat.lifecycle === 'RUNNING') {
      if (sat.on_track) { lead = 'On track. Nothing needs you.'; }
      else {
        var behind = (sat.drivers || []).filter(function (d) {
          return d.late_minutes || d.needs_a_call; });
        lead = behind.length === 1
          ? behind[0].driver_name + ' needs a look.'
          : behind.length + ' drivers need a look.';
      }
      sub = sat.stops_done + ' of ' + sat.stops + ' delivered.';
    } else if (sat.lifecycle === 'SENT') {
      lead = 'Saturday is on the drivers\u2019 phones.';
      sub = 'Nobody has left the barn yet.';
    } else if (sat.lifecycle === 'CLOSEOUT') {
      lead = 'Everyone has been delivered.';
      sub = sat.owed_display + ' still out.';
    } else if (sat.lifecycle === 'COMPLETE') {
      lead = 'Saturday is done.';
      sub = sat.stops + (sat.stops === 1 ? ' delivery' : ' deliveries') +
        ', ' + sat.booked_display + ' booked.';
    } else {
      lead = sat.stage_label;
    }

    return '<section class="card card--stage card--' + esc(String(sat.lifecycle || '').toLowerCase()) + '">' +
      '<p class="stage-when">' + esc(satDateWords(sat.date)) + '</p>' +
      '<p class="stage-state"><strong>' + esc(lead) + '</strong></p>' +
      (sub ? '<p class="sub">' + esc(sub) + '</p>' : '') +
      /* ONE PRIMARY ACTION ON THE SCREEN, NOT ONE PER CARD (5.0H.78).

         The preflight above names the single next thing and carries the button
         for it. Rendering the lifecycle's own action at the same weight gave
         the screen two equally strong buttons — which `operator-simplified`
         caught immediately, and rightly: two primary actions is the same as
         none, because the reader is back to choosing.

         DECIDED HERE, ONCE, AND NEVER CHANGED AFTERWARDS. The first version
         demoted this button from the preflight's own callback, which made the
         screen's appearance depend on when a network request landed: the same
         suite passed alone and failed in the gate, because the machine was
         slower. A person would have seen the same thing — a big red button that
         quietly turns grey a second after the screen paints.

         `preflight_available` is on the TODAY payload precisely so this can be
         known before anything is drawn. The button stays; only its weight
         moves, because `stage-go` is how every flow opens the day. */
      /* `btn--big` STAYS EITHER WAY. Only the EMPHASIS moves. Dropping the size
         with the colour made the day card's control a small quiet button, which
         is a worse tap target on a phone and stopped being the obvious way in
         at all — the opposite of the intent, which was only ever that two
         things should not compete to be the loudest. */
      (sat.stage_action
        ? '<button type="button" class="btn btn--big ' +
            (sat.preflight_available ? 'btn--quiet' : 'btn--primary') +
            '" data-act="stage-go" ' +
            'data-stage="' + esc(sat.stage) + '">' + esc(sat.stage_action) + '</button>'
        : '') +
      dayDetailHtml(sat) +
    '</section>';
  }

  /* WHAT CHOOSING THIS ACTUALLY SAVES.
   *
   * Facts a person can check, in the units they think in: driver hours, driver
   * wages, money kept on the day. Never a score, never a coefficient, and
   * deliberately never the word PROFIT — HSF's wood, fuel and equipment costs
   * are not measured well enough to subtract, so what this shows is what came
   * in less what the drivers were paid, and it says so. */
  function effectHtml(effect) {
    if (!effect) return '';
    var money = function (c) { return '$' + (Math.abs(c) / 100).toFixed(2); };
    var bits = [];
    if (effect.one_fewer_driver) bits.push('one fewer driver out');
    if (effect.one_fewer_reload) bits.push('one fewer trip back to the barn');
    if (effect.fewer_paid_minutes > 5) {
      bits.push('about ' + (Math.round(effect.fewer_paid_minutes / 6) / 10) +
        ' fewer paid hours');
    }
    if (effect.less_driver_labor_cents > 100) {
      bits.push(money(effect.less_driver_labor_cents) + ' less in driver pay');
    }
    if (!bits.length) return '';
    return '<p class="sub sub--quiet">Compared with the next best option: ' +
      esc(bits.join(', ')) + '.</p>';
  }

  /* WHAT HAPPENED TO A CORRECTION PROPOSAL, IN THE SERVER'S WORDS (operator-silent-failures-1, B2).
     "Approved" was the toast for every APPROVE tap, including one on a card Lyle had already
     rejected on his phone, or one stuck mid-apply. The reply carries the real state; say that. */
  function correctionDecisionWords(decision, r) {
    var st = String((r && r.status) || '').toUpperCase();
    if (r && r.already_decided) {
      if (decision === 'APPROVE') {
        if (st === 'REJECTED') return 'Not approved — this was already rejected. Nothing about the order changed.';
        if (st === 'APPLYING') return 'Not finished — this approval is still going through. Look at the order before tapping again.';
        if (st === 'APPROVED') return 'Already approved — nothing more was done.';
        return 'Not approved — HSF could not confirm the state of this proposal. Look at the order.';
      }
      if (st === 'APPROVED') return 'Not rejected — this was already approved.';
      if (st === 'APPLYING') return 'Not rejected — an approval is still going through. Look at the order.';
      return 'Already rejected — nothing about the order changed';
    }
    if (decision === 'APPROVE') {
      if (r && r.status && st !== 'APPROVED') return 'Not approved — HSF says this proposal is ' + st.toLowerCase() + '.';
      return r && r.amount_due_display ? 'Approved — the order is now ' + r.amount_due_display : 'Approved';
    }
    return 'Rejected — nothing about the order changed';
  }

  /* MOVING A CUSTOMER TO ANOTHER DAY.
   *
   * One tap, and then at most one more if it would break a promise HSF has
   * already made — in which case the server says so and this asks, once, in
   * plain words. It never sends the customer anything: agreeing a new date is a
   * conversation, and a rescheduling text that went out because somebody
   * tapped a capacity button is exactly the sort of thing this app refuses to
   * do on Harlan's behalf. */
  function deferCustomers(btn) {
    var ids = String(btn.getAttribute('data-ids') || '').split(',').filter(Boolean);
    if (!ids.length) return;
    var rec = (state.planEnvelope && state.planEnvelope.plan &&
               state.planEnvelope.plan.over_capacity) || null;

    var send = function (confirmBreak, reason) {
      return api('/operator/defer', { method: 'POST', body: {
        date: state.routeDate,
        order_ids: ids,
        to_date: null,                       /* pencilled nowhere until agreed */
        confirm_breaks_promise: !!confirmBreak,
        override_reason: reason || null,
        recommended_order_ids: rec ? rec.deferred.map(function (d) { return d.order_id; }) : null,
        recommended_served_order_ids: null,
        orders_considered: rec ? rec.total_orders : null,
        economics: rec ? rec.economics : null,
        alternatives: rec ? rec.alternatives : null,
        headline: rec ? rec.headline : null,
        why: rec ? rec.why : null
      } });
    };

    /* THE ANSWER IS THE BODY ITSELF (operator-silent-failures-1, B1).
       api() resolves the parsed body, not {data: body}, and it THROWS when the body says ok:false.
       This read `r.data`, so a move the server had made read "Nothing was moved." and the
       promise-break question (HTTP 200, ok:false, needs_confirmation) could never be asked: it
       arrives on err.payload. */
    var askBreak = function (d) {
      /* The consequence, in the customer's terms, before it happens. */
      var who = (d.breaks_promise || []).map(function (b) { return b.name; }).join(' and ');
      if (!confirm(d.message + '\n\n' + who)) return;
      return send(true).then(afterDefer).catch(deferFailed);
    };
    send(false).then(afterDefer).catch(function (err) {
      var d = err && err.payload;
      if (d && d.needs_confirmation) return askBreak(d);
      deferFailed(err);
    });
  }

  function deferFailed(err) {
    /* A reply that could not be read may still have moved them: say so, never "nothing". */
    if (err && err.notData) {
      toast('HSF could not confirm the move. Open ROUTES and check before trying again.');
      return;
    }
    toast('Nothing was moved — ' + (err && err.message ? err.message : 'try again'));
  }

  function afterDefer(r) {
    if (!r || r.ok !== true) {
      toast('Nothing was moved.');
      return;
    }
    var who = (r.moved || []).map(function (m) { return m.customer_name; }).join(', ');
    toast(who + ' moved off this Saturday. ' + (r.next_step || ''));
    /* Re-plan the day WITHOUT them and show the result, because the question
       "does it fit now?" is the only one Harlan has left. */
    renderRoutes();
  }


  /* HOW THE DAY IS ACTUALLY GOING.

     The old Saturday card could say four of nine delivered and nothing else, so
     the answer to "are we alright?" was a feeling. This says whether the day is
     running late, and — the part that is actually worth money — WHICH CUSTOMER
     is about to be let down, by name, while there is still time to ring them.

     Three things it deliberately does not do. It does not call a projected time
     an ETA, because no live traffic or location data exists anywhere in this
     system and naming a source HSF does not have is how a screen starts lying.
     It does not offer to re-plan: the times moving is information, and changing
     a running Saturday is a decision. And when the phone has been quiet for a
     long time it says so rather than converting silence into a confident
     number of minutes behind — "you have not heard from Lowell since 10:12" is
     something Harlan can act on; an invented 90 is not. */
  function liveProgressHtml(live) {
    if (!live || !live.drivers || !live.drivers.length) return '';

    var risky = live.promises_at_risk || [];
    var out = '';

    var behind = live.drivers.filter(function (d) {
      return d.running_state === 'BEHIND' || d.running_state === 'SERIOUSLY_BEHIND';
    });
    var silent = live.drivers.filter(function (d) {
      return d.running_state === 'NO_RECENT_REPORT';
    });

    if (silent.length) {
      out += '<p class="sub"><strong>' +
        silent.map(function (d) {
          return esc(d.driver_name || 'A driver') + ' — nothing since ' +
            esc(d.last_report || 'this morning');
        }).join('. ') + '.</strong></p>';
    }

    if (behind.length) {
      out += '<p class="sub"><strong>' +
        behind.map(function (d) {
          return esc(d.driver_name || 'A driver') + ' is running ' +
            esc(String(Math.round(d.running_behind_minutes))) + ' min behind' +
            (d.projected_finish ? ', finishing about ' + esc(d.projected_finish) : '');
        }).join('. ') + '.</strong></p>';
    }

    if (risky.length) {
      out += '<p class="sub">Worth a call' + (risky.length > 1 ? 's' : '') + ':</p><ul class="sub">' +
        risky.slice(0, 4).map(function (p) {
          return '<li>' + esc(p.name || 'A customer') + ' asked for ' + esc(p.promise) +
            ' — now looking like ' + esc(p.projected_arrival) + '</li>';
        }).join('') +
        (risky.length > 4 ? '<li>and ' + (risky.length - 4) + ' more</li>' : '') +
        '</ul>';
    }

    if (!out) return '';
    /* Said on the screen, not only in the API, because the screen is where
       somebody could mistake this for a tracked position. */
    out += '<p class="sub sub--quiet">Projected from what the drivers have ' +
      'reported. Not live tracking.</p>';
    return out;
  }

  /* WHO, WHAT, WHY, AND ONE THING TO DO.

     Every exception is the same shape, because a person reading at 7am in a
     driveway should not have to work out what shape this one is. */
  function exceptionCard(who, what, why, actionsHtml, cardKeys) {
    return '<div class="exc"' + cardAttr(cardKeys) + '>' +
      '<p class="exc-who">' + who + '</p>' +
      (what ? '<p class="exc-what">' + what + '</p>' : '') +
      (why ? '<p class="exc-why">' + why + '</p>' : '') +
      (actionsHtml || '') +
    '</div>';
  }

  /* WHERE A NOTIFICATION LANDS (notify-lyle-1): the keys the server stamped on this card, the same
     ones a push names (notify-rules.mjs). Drawn as data-card="k1 k2" so [data-card~="k1"] finds it. */
  function cardAttr(keys) {
    var k = (keys || []).filter(function (x) { return /^[a-z]+:[A-Za-z0-9_:\-.]+$/.test(String(x)); });
    return k.length ? ' data-card="' + esc(k.join(' ')) + '"' : '';
  }

  /* THE THREE THINGS YOU CAN DO WITH ANY TASK, IN ONE PLACE (notify-deeplink-1, owner addendum).
     A small "..." on every card and at the bottom of every alert's sheet: SNOOZE (it comes back at a time
     you choose), RESOLVE (closes this one, records who and when) and DON'T ASK AGAIN (closes this one and
     never raises this one again; not the category, not another customer). RESOLVE and DON'T ASK AGAIN need
     a record to close, so they appear for obligations and problems; every other card can be snoozed. */
  function taskIdOf(keys) {
    var ks = (keys || []).filter(function (x) { return /^(obl|exc|stop|drop|late):[A-Za-z0-9_:\-.|]+$/.test(String(x)); });
    var rec = ks.filter(function (x) { return /^(obl|exc):/.test(x); })[0];
    return rec || ks[0] || null;
  }
  function taskMenuHtml(keys) {
    var id = taskIdOf(keys);
    if (!id) return '';
    var closable = /^(obl|exc):/.test(id);
    var snooze = function (preset, label) {
      return '<button type="button" class="btn btn--quiet btn--sm" data-act="task-snooze" data-task="' + esc(id) +
        '" data-preset="' + preset + '">' + label + '</button>'; };
    return '<details class="taskmenu" data-task-menu="' + esc(id) + '"><summary class="taskmenu-sum" aria-label="More: snooze, resolve, don\u2019t ask again">\u2026</summary>' +
      '<div class="taskmenu-body">' +
        '<p class="sub">Snooze, and bring it back:</p>' +
        '<div class="rowcard-actions">' + snooze('2H', 'IN 2 HOURS') + snooze('TOMORROW', 'TOMORROW 8 AM') + snooze('WEEK', 'NEXT WEEK') + '</div>' +
        (closable
          ? '<div class="rowcard-actions">' +
              '<button type="button" class="btn btn--quiet btn--sm" data-act="task-arm" data-task="' + esc(id) + '" data-do="task-resolve">RESOLVE</button>' +
              '<button type="button" class="btn btn--quiet btn--sm" data-act="task-arm" data-task="' + esc(id) + '" data-do="task-dont">DON\u2019T ASK AGAIN</button>' +
            '</div>'
          : '') +
      '</div></details>';
  }
  /* Added at the bottom of the sheet an alert opened (placeOpen), for the alert's own task. */
  function taskMenuInSheet(taskId) {
    if (!taskId) return;
    whenSheet(function (body) {
      if (body.querySelector('.taskmenu')) return;
      var d = document.createElement('div');
      d.innerHTML = taskMenuHtml([taskId]);
      if (d.firstChild) body.appendChild(d.firstChild);
    });
  }
  function taskActionRun(act, t) {
    var task = t.getAttribute('data-task');
    var body = { task_id: task };
    if (act === 'task-snooze') { body.action = 'SNOOZE'; body.preset = t.getAttribute('data-preset'); }
    else if (act === 'task-resolve') body.action = 'RESOLVE';
    else body.action = 'DONT_ASK_AGAIN';
    return api('/operator/task-action', { method: 'POST', body: body }).then(function (r) {
      toast(r && r.says ? r.says : 'Done.');
      if (document.getElementById('opSheet')) closeSheet();
      if (state.screen === 'today') renderToday(); else render();
    }).catch(function (e) { toast('That did not save: ' + e.message); });
  }

  /* ---------------------------------------------------------------------------
     DRIVER OUTREACH (DO1, 2026-09-22)

     Bray's sheet for one day. The staffing engine already decided who is needed; this shows the ONE group text
     (the team, then everyone else), who is on it, and a one-tap way to record each reply. HSF never sends: TEXT opens
     Google Voice with the group text, I SENT IT is Bray's own confirmation. (A card still carries which KIND of need it
     is, a SOFT ASK or a WORK OFFER, but there is no per-driver draft any more.)
     --------------------------------------------------------------------------- */
  var OUTREACH_PILL = {
    WORK_CONFIRMED: 'pill--ok', ASSIGNED: 'pill--ok', CAN_DRIVE: 'pill--ok', WORK_OFFERED: 'pill--warn',
    SOFT_AVAILABLE: 'pill--soft', UNSURE: 'pill--warn', ASKED: 'pill--quiet', NOT_ASKED: 'pill--quiet',
    UNAVAILABLE: 'pill--quiet'
  };
  /* WHAT THE DRIVER SAID, AS A COLOURED LABEL (owner-review-train-3): green YES, grey NOT SURE, red NO.
     Anything that is not an answer yet (asked, offered, not asked) keeps its quiet words.
     Release B: the labels read the availability contract's statuses (availability-truth-1): CAN_DRIVE is a
     YES; the old "could work, not booked" soft answer (SOFT_AVAILABLE) is a NOT SURE, never a YES. */
  var ANSWER_OF = { WORK_CONFIRMED: 'YES', ASSIGNED: 'YES', CAN_DRIVE: 'YES', SOFT_AVAILABLE: 'MAYBE', UNSURE: 'MAYBE', UNAVAILABLE: 'NO' };
  function answerOf(c) { return ANSWER_OF[c.status] || null; }
  /* the one thing the colour alone does not say: booked work versus could-work (kept from the old pill) */
  var STATUS_WORDS_SHOWN = { WORK_CONFIRMED: 1, ASSIGNED: 1, SOFT_AVAILABLE: 1 };
  function sayWords(c) { return c.status_words && STATUS_WORDS_SHOWN[c.status] ? ' <span class="dro-status">' + esc(String(c.status_words)) + '</span>' : ''; }
  function answerLabelHtml(c) {
    var a = answerOf(c);
    if (a === 'YES') return '<span class="ans-label ans-yes">YES</span>' + sayWords(c);
    if (a === 'MAYBE') return '<span class="ans-label ans-maybe">NOT SURE</span>' + sayWords(c);
    if (a === 'NO') return '<span class="ans-label ans-no">NO</span>' + sayWords(c);
    return '<span class="pill ' + (OUTREACH_PILL[c.status] || '') + '">' + esc(String(c.status_words || '').toUpperCase()) + '</span>';
  }
  /* THE FIVE ROWS OF THE CONTACT SCREEN (availability-truth-1), in the order a person asks: who still
     needs asking, who has not answered, who can drive, who cannot, who is not sure. */
  var OUTREACH_GROUPS = [
    ['NEEDS_ASKING', 'NEEDS ASKING'], ['WAITING', 'WAITING FOR ANSWER'], ['CAN_DRIVE', 'CAN DRIVE'],
    ['CANNOT', 'CAN’T'], ['MAYBE', 'MAYBE']
  ];
  function money2(c) { return (c === null || c === undefined) ? '' : '$' + (Number(c) / 100).toFixed(0); }
  function outreachCardHtml(c, lead, date) {
    var type = c.outreach_type;
    var isOffer = type === 'WORK_OFFER';
    var badge = isOffer ? '<p class="dro-kind dro-kind--offer">WORK OFFER · real work from the plan</p>' : '';
    var facts = [];
    if (c.available_words) facts.push([c.group === 'CAN_DRIVE' ? 'Hours' : 'Available', c.available_words]);
    if (c.work) {
      facts.push([isOffer || c.status === 'WORK_OFFERED' ? 'The work' : (c.status === 'WORK_CONFIRMED' ? 'Confirmed for' : 'Would work'),
        c.work.starts + ' to ' + c.work.ends + ' (estimate)']);
      if (c.work.paid_words) facts.push(['Paid', 'about ' + c.work.paid_words + (c.work.pay_cents ? ' · about ' + money2(c.work.pay_cents) : '')]);
    }
    if (c.truck) facts.push(['Truck', c.truck === 'ESTIMATED' ? 'size estimated' : (c.truck === 'OBSERVED' ? 'seen on a real load' : 'size stated')]);
    var needs = c.group === 'NEEDS_ASKING';
    /* NO TEXT ON A PERSON (owner rule 2026-10-11): drivers are asked by ONE group text, in the two steps above the list
       (TEAM, then EVERYONE ELSE if still short). A card records the ANSWER and nothing else; the per-driver WORK OFFER
       draft is deleted (operator-release-b-1). */
    var changed = c.shift_changed
      ? '<p class="note-inline"><strong>Shift changed.</strong> ' + esc(c.shift_changed.words) + '</p>' +
        (c.shift_changed.kind === 'WORK_REMOVED'
          ? '<button type="button" class="btn btn--quiet btn--sm" data-act="outreach-release" data-id="' + esc(c.driver_id) +
              '" data-date="' + esc(date) + '">RELEASE ' + esc(String(c.first || '').toUpperCase()) + '</button>' : '')
      : '';
    var av = c.availability || {};
    var sub = '';
    if (c.group === 'WAITING' && av.asked_at) sub = 'You said you sent it. Waiting on the answer.';
    var override = av.override ? '<p class="sub">You changed what ' + esc(c.first) + ' told us.</p>' : '';
    return '<div class="dro' + (c.usable === false ? ' dro--muted' : '') + '" data-oc="' + esc(c.driver_id) + '" data-group="' + esc(c.group) + '">' +
      '<p class="dro-head"><strong>' + esc(c.name) + '</strong> ' + answerLabelHtml(c) + '</p>' +
      (c.why && needs ? '<p class="sub">' + esc(c.why) + '</p>' : '') +
      (c.usable === false && c.unusable ? '<p class="sub">' + esc(c.unusable) + '</p>' : '') +
      (!c.usable || !c.type_why || c.usable === false ? '' : '<p class="sub">' + esc(c.type_why) + '</p>') +
      (facts.length ? '<dl class="dro-facts">' + facts.map(function (f) {
        return '<dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd>'; }).join('') + '</dl>' : '') +
      (c.note ? '<p class="sub">They said: “' + esc(c.note) + '”</p>' : '') +
      override +
      (c.reconfirm && c.reconfirm.length ? '<p class="note-inline">' + esc(c.reconfirm.join(' ')) + '</p>' : '') +
      changed + badge + (sub ? '<p class="sub">' + esc(sub) + '</p>' : '') +
      /* THEIR ANSWER IS THREE BUTTONS (owner-review-train-3, owner 2026-10-08: "no free-text box, just YES / NOT
         SURE / NO"). YES needs no hours: it means the whole day (availability-truth-1: stored as the planner's
         YES, never as a MAYBE), and a limited day is the Who-is-driving sheet's optional hours. The server's
         free-text reader is for messages that are imported, not for this screen. */
      (c.status !== 'ASSIGNED' ? '<div class="dro-answers" role="group" aria-label="Their answer">' +
        [['YES', 'YES', 'ans-yes'], ['MAYBE', 'NOT SURE', 'ans-maybe'], ['NO', 'NO', 'ans-no']].map(function (a) {
          return '<button type="button" class="btn btn--sm ans-btn ' + a[2] + (answerOf(c) === a[0] ? ' is-on' : '') + '" data-act="outreach-answer" data-id="' +
            esc(c.driver_id) + '" data-date="' + esc(date) + '" data-answer="' + a[0] + '" aria-pressed="' + (answerOf(c) === a[0] ? 'true' : 'false') + '">' + a[1] + '</button>';
        }).join('') + '</div>' : '') +
    '</div>';
  }
  /* THE GROUP TEXT, IN TWO STEPS (owner rule 2026-10-11). Drivers are asked by ONE group text: 1. the TEAM, and only
     when that was sent and the day is still short, 2. EVERYONE ELSE. Nobody is texted one by one. TEXT opens the
     existing two-step Google Voice sheet (the numbers, then the message); I SENT IT is the owner's own word that he
     sent it. Opening Google Voice records nothing. Who is on each list is the server's: no NO, no inactive driver. */
  function groupStepHtml(scope, n, title, g, date) {
    var who = g.recipients || [];
    var head = '<h3 class="dro-round-h">' + n + '. ' + title + ' (' + who.length + ')</h3>';
    var list = who.length ? '<dl class="dro-facts dro-recips">' + who.map(function (r) {
      return '<dt data-recip="' + esc(r.driver_id) + '">' + esc(r.name) + '</dt><dd>' + (r.phone ? esc(phoneWords(r.phone)) : 'no number on file') + '</dd>';
    }).join('') + '</dl>' : '<p class="sub">Nobody is left on this list.</p>';
    var body = '<p class="riskmsg">' + esc(g.message) + '</p>' + list;
    var acts;
    if (g.sent) {
      acts = '<p class="sub" data-group-sent="' + scope + '">You said you sent this' + (g.sent_at ? ' at ' + esc(prettyClock(g.sent_at)) : '') + '. Waiting on the answers.</p>';
    } else if (who.length) {
      acts = '<div class="rowcard-actions"><button type="button" class="btn btn--primary" data-act="outreach-group-text" data-scope="' + scope + '" data-date="' + esc(date) + '">TEXT THE ' +
        (scope === 'TEAM' ? 'TEAM' : 'REST') + '</button>' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="outreach-group-sent" data-scope="' + scope + '" data-date="' + esc(date) + '">I SENT IT</button></div>';
    } else acts = '';
    return '<section class="dro dro-round" data-round="' + scope + '">' + head + body + acts + '</section>';
  }
  function groupRoundHtml(gr, date) {
    if (!gr) return '';
    var out = '';
    var hasTeam = (gr.team.recipients || []).length || gr.team.sent;
    if (hasTeam) out += groupStepHtml('TEAM', 1, 'TEAM', gr.team, date);
    /* With nobody on the team (no preferred drivers) the one step is simply EVERYONE. */
    if (gr.everyone.offered || gr.everyone.sent) out += groupStepHtml('EVERYONE', hasTeam ? 2 : 1, hasTeam ? 'EVERYONE ELSE' : 'EVERYONE', gr.everyone, date);
    else if ((gr.everyone.recipients || []).length && (gr.team.recipients || []).length) {
      out += '<p class="sub" data-round-note="EVERYONE">If the day is still short after the team answers, EVERYONE ELSE appears here.</p>';
    }
    /* NEITHER STEP IS OFFERED: say so, rather than leave a sheet that looks broken. */
    if (!out) out = '<p class="sub" data-round-note="NONE">No group text to send right now. It appears here when some drivers are marked as your team, or when the day is short.</p>';
    return out;
  }
  /* ONE LINE AT THE TOP: can this day be driven at all, before anyone runs the planner. */
  function feasibilityHtml(f) {
    if (!f || f.state === 'NO_DELIVERIES') return '';
    var bad = f.state === 'NOT_ENOUGH_CAPACITY';
    var first = bad ? (f.short[0] && f.short[0].says) : String(f.line || '').replace(/^READY TO PLAN: /, '');
    return '<div class="dro-feas ' + (bad ? 'dro-feas--bad' : 'dro-feas--ok') + '" role="status" data-feasibility="' + esc(f.state) + '">' +
      '<p class="dro-feas-line"><strong>' + esc(f.label) + '</strong> ' + esc(first || '') + '</p>' +
      (bad ? (f.short || []).slice(1, 3).map(function (x) { return '<p class="sub">' + esc(x.says) + '</p>'; }).join('') : '') +
    '</div>';
  }
  function outreachBodyHtml(v) {
    var d = v.date;
    var choice = '';
    var ch = v.choices || {};
    if (ch.suggested && !ch.suggested.chosen) {
      choice += '<div class="dro dro--choice"><p class="dro-head"><strong>A cheaper plan</strong></p>' +
        '<p class="sub">With ' + esc(ch.suggested.drivers.join(' and ')) + ' the day is expected to cost about ' +
          money2(ch.suggested.saves_cents) + ' less. Nobody is contacted unless you choose it.</p>' +
        '<div class="rowcard-actions"><button type="button" class="btn btn--dark btn--sm" data-act="outreach-choose" ' +
          'data-date="' + esc(d) + '" data-option="SUGGESTED">USE THIS PLAN</button></div></div>';
    }
    if (ch.resilience && !ch.resilience.chosen) {
      choice += '<div class="dro dro--choice"><p class="dro-head"><strong>A better-prepared plan</strong></p>' +
        '<p class="sub">' + esc(ch.resilience.drivers.join(' and ')) + ': about ' + money2(ch.resilience.extra_cents) +
          ' more (' + esc(ch.resilience.premium_pct) + '%), and it ' + esc((ch.resilience.benefits || []).join('; ')) +
          '. The cheapest plan stays the plan unless you choose this.</p>' +
        '<div class="rowcard-actions"><button type="button" class="btn btn--dark btn--sm" data-act="outreach-choose" ' +
          'data-date="' + esc(d) + '" data-option="RESILIENCE">USE THIS PLAN</button></div></div>';
    }
    var byId = {};
    (v.candidates || []).forEach(function (c) { byId[c.driver_id] = c; });
    var groups = '';
    OUTREACH_GROUPS.forEach(function (g) {
      var ids = ((v.groups || {})[g[0]] || []).filter(function (id) { return byId[id]; });
      if (!ids.length) return;
      var cards = ids.map(function (id, i) {
        var c = byId[id];
        return { html: outreachCardHtml(c, false, d), i: i };
      });
      var SHOW = 8;
      var head = cards.slice(0, g[0] === 'NEEDS_ASKING' ? SHOW : cards.length).map(function (x) { return x.html; }).join('');
      var rest = g[0] === 'NEEDS_ASKING' ? cards.slice(SHOW) : [];
      groups += '<section class="dro-group" data-group="' + g[0] + '"><h3 class="dro-group-h">' + g[1] + ' (' + ids.length + ')</h3>' + head +
        (rest.length ? '<details class="dro-more"><summary>MORE DRIVERS (' + rest.length + ')</summary>' +
          rest.map(function (x) { return x.html; }).join('') + '</details>' : '') + '</section>';
    });
    return feasibilityHtml(v.feasibility) + groupRoundHtml(v.group_round, d) +
      (v.lyle ? '<p class="dro-lyle">' + esc(v.lyle) + '</p>' : '') +
      (v.updating ? '<p class="note-inline">STAFFING UPDATING — something changed; the answer below is being worked out again.</p>' : '') +
      choice + (groups || '<p class="empty">Nobody to contact for this day.</p>') +
      '<p class="sub"><strong>HSF does not send these.</strong> TEXT opens Google Voice with the group text; you send it, then tap I SENT IT.</p>';
  }
  function openOutreachSheet(date) {
    state.outreachDate = date;
    openSheet({ title: 'Drivers for ' + satDateWords(date), subtitle: 'Who to text, and what they said.', okLabel: null,
      cancelLabel: 'Done', staticActions: true, body: '<p class="empty">Loading…</p>' });
    return refreshOutreachSheet();
  }
  function refreshOutreachSheet() {
    var date = state.outreachDate;
    if (!date) return null;
    return api('/operator/outreach?date=' + encodeURIComponent(date)).then(function (v) {
      state.outreach = v;
      var body = document.getElementById('sheetBody');
      if (body) body.innerHTML = outreachBodyHtml(v);
    }).catch(function (e) { toast('Could not load drivers: ' + e.message); });
  }
  function outreachPost(body) {
    return api('/operator/outreach', { method: 'POST', body: body });
  }

  /* WHAT CHANGED (OCP1). The feed is a different question from TODAY: not "what do I do" but "what
     happened". Active items that still need a person come first and clear themselves when done;
     resolved ones and plain news are quieter. Nothing here sends anything to anybody. */
  function eventAgo(iso) {
    var ms = Date.now() - Date.parse(iso);
    if (!isFinite(ms)) return '';
    var m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
    var dd = Math.round(h / 24);
    return dd + (dd === 1 ? ' day ago' : ' days ago');
  }
  function eventRowHtml(e) {
    var cls = 'evrow' + (e.active ? ' evrow--active' : ' evrow--done') +
      (e.active && e.severity === 'URGENT' ? ' evrow--urgent' : '');
    var tag = e.active ? (e.action_required ? 'NEEDS YOU' : 'OPEN') : (e.resolved_reason === 'HISTORY' ? '' : 'DONE');
    return '<li class="' + cls + '">' +
      '<p class="evrow-head"><strong>' + esc(e.words) + '</strong>' +
        (tag ? ' <span class="pill' + (e.active && e.action_required ? ' pill--warn' : ' pill--quiet') + '">' + esc(tag) + '</span>' : '') +
        ' <span class="evrow-when">' + esc(eventAgo(e.occurred_at)) + '</span></p>' +
      '<p class="evrow-what">' + esc(e.summary) + '</p>' +
      (e.active && (e.url || e.open_screen)
        ? '<button type="button" class="btn btn--quiet btn--sm" data-act="activity-open" data-screen="' +
            esc(e.open_screen || 'today') + '"' + (e.url ? ' data-url="' + esc(e.url) + '"' : '') +
            (e.notification_id ? ' data-ev="' + esc(e.notification_id) + '"' : '') +
            (e.task_id ? ' data-task="' + esc(e.task_id) + '"' : '') + '>OPEN</button>' : '') +
    '</li>';
  }
  /* THE ONE LINK (today-focus-1): "Recent changes (N)", N being the information cards and the
     changes of the last two days that sit behind it. */
  var todayRecentCount = { info: 0, events: 0 };
  function paintRecentLink() {
    var l = el('recentLink');
    if (!l) return;
    var n = (todayRecentCount.info || 0) + (todayRecentCount.events || 0);
    l.textContent = 'Recent changes' + (n ? ' (' + n + ')' : '') + ' and the day’s status';
  }
  /* WHERE THE DAY IS AND WHO ACTS NEXT, IN ONE TAPPABLE LINE (today-focus-1). The day card's own
     words when it has no action for this person; a quiet Saturday otherwise. */
  function todayNextLineHtml(c, sat, othersNeedYou) {
    var date = (c && c.date) || (sat && sat.date) || '';
    var kicker, head, says;
    if (c && c.concern) {
      kicker = (c.short || '') + (c.stage_words ? ' · ' + c.stage_words : '');
      head = c.concern.head || '';
      says = c.concern.says || '';
      /* The day's own "Nothing needs you." must not sit above a list of things that do. */
      if (othersNeedYou && /^Nothing needs you\.?$/i.test(says.trim())) says = '';
    } else if (sat && sat.date) {
      kicker = satDateWords(sat.date);
      head = String(sat.stage_label || 'Nothing booked');
      says = '';
    } else { return ''; }
    var money = c && (c.stage === 'MONEY_BACK' || c.stage === 'DRIVERS_PAID' || c.stage === 'DAY_CLOSED');
    return '<section class="card--cycle cycle-line' + (c && c.waiting_on ? ' card--cycle-waiting' : '') +
        '" data-stage="' + esc((c && c.stage) || '') + '" data-date="' + esc(date) + '">' +
      '<button type="button" class="cycle-line-btn" data-main="1" data-act="' + (money ? 'day-review' : 'go-routes') +
        '" data-date="' + esc(date) + '">' +
        '<span class="cycle-line-label">Next</span>' +
        '<span class="cycle-kicker">' + esc(kicker) + '</span>' +
        '<span class="cycle-head">' + esc(head) + '</span>' +
        (says ? '<span class="cycle-says">' + esc(says) + '</span>' : '') +
        '<span class="cycle-line-go" aria-hidden="true">›</span>' +
      '</button>' + cyclePlanHtml(c) + '</section>';
  }
  function loadActivityPeek() {
    api('/operator/events?limit=3&days=2').then(function (r) {
      var box = el('activityBody');
      if (!box) return;
      var evs = (r && r.events) || [];
      todayRecentCount.events = evs.length;
      paintRecentLink();
      box.innerHTML = '<section class="card"><h2>What changed</h2>' +
        (evs.length ? '<ul class="evlist">' + evs.map(eventRowHtml).join('') + '</ul>'
                    : '<p class="sub">Nothing new in the last two days.</p>') +
        '<div class="rowcard-actions"><button type="button" class="btn btn--quiet btn--sm" data-act="go-activity">' +
          'SEE EVERYTHING THAT CHANGED</button></div></section>';
    }).catch(function () { /* the feed is a convenience; TODAY stands without it */ });
  }
  function renderActivity() {
    el('main').innerHTML =
      '<section class="card"><button type="button" class="btn btn--quiet btn--sm" data-act="go-today">\u2039 Today</button>' +
        '<h2 style="margin-top:8px">What changed</h2>' +
        '<p class="sub">Newest first. Anything that still needs you is at the top and clears itself ' +
          'when it is done. HSF does not text anybody from here.</p></section>' +
      '<div id="activityList"><section class="card"><p class="empty">Loading…</p></section></div>';
    api('/operator/events?limit=80&days=14').then(function (r) {
      var evs = (r && r.events) || [];
      var open = evs.filter(function (e) { return e.active; });
      var past = evs.filter(function (e) { return !e.active; });
      el('activityList').innerHTML =
        (open.length ? '<section class="card"><h2>Still open</h2><ul class="evlist">' + open.map(eventRowHtml).join('') + '</ul></section>' : '') +
        '<section class="card"><h2>History</h2>' +
          (past.length ? '<ul class="evlist">' + past.map(eventRowHtml).join('') + '</ul>'
                       : '<p class="sub">Nothing has changed in the last two weeks.</p>') +
        '</section>';
    }).catch(function (err) {
      el('activityList').innerHTML = '<section class="card"><p class="err">Could not load: ' + esc(err.message) + '</p></section>';
    });
  }

  /* =========================================================================
     CUSTOMER MESSAGES — ONE SHARED QUEUE FOR BRAY AND LYLE (customer-messaging-1, 2026-10-06)

     Every customer message owed, one compact row each: who, what kind, why it is due, how late,
     its status, and ONE primary action. The words and every other control sit behind MORE, so 14
     follow-ups are 14 rows, not 14 screens. Overdue first, then due today, then upcoming; history
     (sent today, skipped) loads only when opened.

     HSF sends nothing. TEXT copies the words and opens Google Voice; only I SENT IT records a
     send, through the endpoint that has always recorded that kind of message, and then the row is
     gone for both owners because the server says so. Reorder asks live here (owner bug 2026-10-06:
     they used to sit on ORDERS above the active orders).
     ========================================================================= */
  var MSGQ_TYPE = { ACK: 'ORDER RECEIVED', DAY_BEFORE: 'DAY BEFORE', DAY_BEFORE_UPDATE: 'PLAN CHANGED',
    FOLLOW_UP: 'DAY-AFTER CHECK-IN', REVIEW_REQUEST: 'REVIEW REQUEST', THANK_YOU: 'THANK-YOU',
    REORDER: 'REORDER', REORDER_FOLLOW_UP: 'REORDER FOLLOW-UP' };
  /* The three day-after steps: one row per delivery, always its single next step (day-after-1). */
  var MSGQ_DAY_AFTER = { FOLLOW_UP: 'FOLLOW_UP_SENT', REVIEW_REQUEST: 'REVIEW_REQUEST_SENT', THANK_YOU: 'THANK_YOU_SENT' };
  function msgqWho(identity) {
    var u = String(identity || '').toUpperCase();
    return u === 'BRAY' ? 'Bray' : (u === 'OPERATOR' ? 'Lyle' : (identity || 'someone'));
  }
  function msgqStatusHtml(it) {
    if (it.status === 'WAITING_ON_PLAN') return '<span class="pill pill--soft" data-status="WAITING_ON_PLAN">WAITING ON APPROVED PLAN</span>';
    if (it.stale_kind === 'PLAN_CHANGED') return '<span class="pill pill--bad" data-status="STALE">STALE · REVIEW UPDATE</span>';
    if (it.stale_kind === 'DRAFT_MAY_BE_STALE') return '<span class="pill pill--warn" data-status="STALE">DRAFT MAY BE STALE</span>';
    if (it.blocked_reason) return '<span class="pill pill--warn" data-status="BLOCKED">' + esc(it.blocked_reason) + '</span>';
    if (it.type === 'REORDER' && it.reorder_state === 'ELIGIBLE') return '<span class="pill pill--soft" data-status="READY">NEEDS APPROVAL</span>';
    return '<span class="pill pill--ok" data-status="READY">READY</span>';
  }
  /* A test and styling hook, never shown: only these known words can reach the attribute. */
  var MSGQ_STATUS_KEYS = { READY: 'READY', WAITING_ON_PLAN: 'WAITING_ON_PLAN', STALE: 'STALE', SUPPRESSED: 'SUPPRESSED' };
  function msgqStatusKey(it) { return MSGQ_STATUS_KEYS[it && it.status] || 'OTHER'; }
  function msgqWhen(it) {
    if (MSGQ_DAY_AFTER[it.type] && it.overdue_words) return it.overdue_words;
    if (it.bucket === 'OVERDUE' && it.age_days) return it.age_days === 1 ? '1 day late' : it.age_days + ' days late';
    if (it.bucket === 'UPCOMING' && it.due_date) return 'Due ' + it.due_date;
    return it.bucket === 'OVERDUE' ? 'Overdue' : 'Due today';
  }
  function msgqRowHtml(it) {
    var name = it.display_name || it.customer_name || 'Customer';
    var p = it.primary;
    var draft = it.draft || '';
    var edited = it.owner_edit
      ? '<p class="rowcard-meta">Edited by ' + esc(msgqWho(it.owner_edit.by)) + ' ' + esc(niceStamp(it.owner_edit.at)) + '</p>' : '';
    var more =
      (it.customer ? '<p class="rowcard-meta">Greets them as: <strong>' + esc(it.customer) + '</strong></p>' : '') +
      (it.stale_reason ? '<p class="note-inline note-inline--warn">' + esc(it.stale_reason) + '</p>' : '') +
      (it.detail ? '<p class="rowcard-meta">' + esc(it.detail) + '</p>' : '') +
      (draft || it.auto_draft
        ? '<label class="field"><span>The words (edit them if you like)</span>' +
            '<textarea class="msgq-text" id="msgqText_' + esc(it.key) + '" rows="5">' + esc(draft) + '</textarea></label>' + edited +
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-save" data-key="' + esc(it.key) + '">SAVE MY EDIT</button>' +
            (it.stale_kind === 'DRAFT_MAY_BE_STALE'
              ? '<button type="button" class="btn btn--sm" data-act="msgq-rebuild" data-key="' + esc(it.key) + '">REBUILD DRAFT</button>' +
                '<button type="button" class="btn btn--sm" data-act="msgq-keep" data-key="' + esc(it.key) + '">KEEP MY EDIT</button>'
              : '') +
          '</div>'
        : '') +
      '<div class="rowcard-actions">' +
        (draft && !it.blocked_reason && it.status !== 'WAITING_ON_PLAN'
          ? '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-copy" data-key="' + esc(it.key) + '">COPY</button>' +
            (MSGQ_DAY_AFTER[it.type] || it.type === 'REORDER_FOLLOW_UP' || it.type === 'REORDER'
              ? '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-sent" data-key="' + esc(it.key) + '">I SENT IT</button>' : '')
          : '') +
        (it.type === 'FOLLOW_UP' ? '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-skip" data-key="' + esc(it.key) + '">SKIP</button>' : '') +
        (it.type === 'REVIEW_REQUEST'
          ? '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-rv" data-rv="ALREADY_REVIEWED" data-key="' + esc(it.key) + '">ALREADY REVIEWED</button>' +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-rv" data-rv="NOT_NOW" data-key="' + esc(it.key) + '">NOT NOW</button>' : '') +
        (it.type === 'REORDER' && it.reorder_state === 'ELIGIBLE'
          ? '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-approve" data-key="' + esc(it.key) + '">APPROVE FOR LATER</button>' : '') +
        (it.type === 'REORDER'
          ? '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-rr" data-rr="SKIP" data-key="' + esc(it.key) + '">SKIP</button>' +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-rr" data-rr="HOLD" data-key="' + esc(it.key) + '">HOLD</button>'
          : '') +
        /* THEY REPLIED stays reachable (customer-messaging-2): live 5.0H.106.1's reorder screen offered it
           on every follow-up row, and it is how a reply or an opt-out is recorded. */
        (it.type === 'REORDER_FOLLOW_UP' && it.reorder_id
          ? '<button type="button" class="btn btn--quiet btn--sm" data-act="rr-reply" data-id="' + esc(it.reorder_id) + '">THEY REPLIED</button>' : '') +
        (it.type === 'REORDER' || it.type === 'REORDER_FOLLOW_UP'
          ? '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-rr" data-rr="STOP" data-key="' + esc(it.key) + '">STOP TEXTING</button>' : '') +
        (it.order_id ? '<button type="button" class="btn btn--quiet btn--sm" data-act="order-edit" data-id="' + esc(it.order_id) + '">OPEN THE ORDER</button>' : '') +
      '</div>';
    return '<div class="rowcard msgq-row" data-msgq="' + esc(it.key) + '" data-type="' + esc(it.type) +
        '" data-msgq-status="' + msgqStatusKey(it) + '"' +
        (MSGQ_DAY_AFTER[it.type] ? ' data-followup="' + esc(it.order_id) + '"' : '') +
        (it.reorder_id ? ' data-rr="' + esc(it.reorder_id) + '" data-rrstate="' + esc(it.reorder_state || '') + '"' : '') + '>' +
      '<div class="rowcard-top"><strong>' + esc(name) + '</strong><span class="pill pill--quiet">' + esc(MSGQ_TYPE[it.type] || it.type) + '</span></div>' +
      '<p class="rowcard-meta msgq-why">' + msgqStatusHtml(it) + ' ' + esc(msgqWhen(it)) + ' · ' + esc(it.why_due || '') + '</p>' +
      '<div class="rowcard-actions msgq-act">' +
        (p && p.act === 'msgq-text' && phoneWords(it.phone)
          ? '<button type="button" class="btn btn--primary btn--sm msgq-sms" data-act="msgq-text" data-key="' + esc(it.key) + '">' + esc(p.label) + '</button>'
          : (p && p.act !== 'msgq-text' ? '<button type="button" class="btn btn--primary btn--sm" data-act="' + esc(p.act) + '" data-key="' + esc(it.key) + '">' + esc(p.label) + '</button>' : '')) +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="msgq-expand" data-key="' + esc(it.key) + '" aria-expanded="false">MORE</button>' +
      '</div>' +
      '<div class="msgq-more" hidden>' + more + '</div>' +
    '</div>';
  }
  function msgqGroupHtml(title, rows, bucket) {
    if (!rows.length) return '';
    return '<section class="card msgq-group" data-bucket="' + esc(bucket) + '"><h2>' + esc(title) + ' · ' + rows.length + '</h2>' +
      rows.map(msgqRowHtml).join('') + '</section>';
  }
  function renderMessages() {
    var filter = state.msgFilter || '';
    el('main').innerHTML =
      '<section class="card msgq-head"><button type="button" class="btn btn--quiet btn--sm" data-act="go-today">‹ Today</button>' +
        '<h2 style="margin-top:8px">Customer messages</h2>' +
        '<div class="msgq-chips" role="group" aria-label="Which messages">' +
          '<button type="button" class="btn btn--sm ' + (filter === 'WAITING' ? 'btn--quiet' : 'btn--primary') + '" data-act="msgq-all">TO SEND</button> ' +
          '<button type="button" class="btn btn--sm ' + (filter === 'WAITING' ? 'btn--primary' : 'btn--quiet') + '" data-act="wait-filter" id="msgqWaitChip">WAITING ON CUSTOMERS' +
            (waitBox ? ' \u00b7 ' + waitBox.rows.length : '') + '</button>' +
        '</div>' +
        '<p class="sub" id="msgqSummary">Loading…</p>' +
        '<p id="msgqDayAfter" hidden></p>' +
        (filter === 'REORDER'
          ? '<p class="sub">Showing reorder texts. <button type="button" class="btn btn--quiet btn--sm" data-act="msgq-all">SHOW EVERY MESSAGE</button></p>'
          : '') +
      '</section>' +
      '<div id="msgqList"></div>';
    return loadMessages();
  }
  function loadMessages() {
    var filter = state.msgFilter || '';
    if (filter === 'WAITING') {
      var sumW = el('msgqSummary'); if (sumW) sumW.textContent = 'Customers HSF has asked something and not heard back from. Bray and Lyle see the same list.';
      return reloadWaiting().then(function () { paintWaiting(); });
    }
    loadWaiting(false);
    /* Back from the day it opened: the list comes back where it was (spec 10). */
    var keepY = state.msgqKeepY !== null && state.msgqKeepY !== undefined ? state.msgqKeepY : (window.scrollY || 0);
    state.msgqKeepY = null;
    return api('/operator/messages' + (filter ? '?type=' + encodeURIComponent(filter) : '')).then(function (d) {
      if (state.screen !== 'messages' || !el('msgqList')) return;
      state.msgq = d;
      var items = d.items || [];
      var c = d.counts || {};
      var sum = el('msgqSummary');
      var dayN = items.filter(function (i) { return MSGQ_DAY_AFTER[i.type]; }).length;
      var startEl = el('msgqDayAfter');
      if (startEl) {
        startEl.hidden = !dayN;
        startEl.innerHTML = dayN ? '<button type="button" class="btn btn--primary btn--sm" data-act="dayafter-open">DAY-AFTER TEXTS: ' +
          dayN + ' \u00b7 ONE AT A TIME</button>' : '';
      }
      if (sum) sum.textContent = items.length
        ? (items.length + ' to handle' + (c.overdue ? ' · ' + c.overdue + ' overdue' : '') +
           '. HSF sends nothing: TEXT, send it from your phone, then I SENT IT.')
        : 'Nobody is owed a message right now.';
      /* Blocking today's deliveries first, then the rest by when it was due (owner 2026-10-06). */
      var blocking = items.filter(function (i) { return i.blocks_today; });
      var by = function (b) { return items.filter(function (i) { return !i.blocks_today && i.bucket === b; }); };
      var up = by('UPCOMING');
      var awaiting = d.awaiting_reply || [], sup = d.suppressed || [], held = d.reorders_on_hold || [];
      el('msgqList').innerHTML =
        msgqGroupHtml('Blocking today\u2019s deliveries', blocking, 'BLOCKING') +
        msgqGroupHtml('Overdue', by('OVERDUE'), 'OVERDUE') +
        msgqGroupHtml('Due today', by('TODAY'), 'TODAY') +
        (up.length ? '<section class="card msgq-group" data-bucket="UPCOMING"><details class="det"><summary>Upcoming · ' + up.length +
          '</summary>' + up.map(msgqRowHtml).join('') + '</details></section>' : '') +
        '<section class="card msgq-history">' +
          (awaiting.length ? '<details class="det"><summary>Sent, what did they say? · ' + awaiting.length + '</summary>' +
            followUpAwaitingBlock(d) + '</details>' : '') +
          (held.length ? '<details class="det"><summary>Reorders on hold · ' + held.length + '</summary>' +
            held.map(function (o) { return reorderRowHtml(o, 'held'); }).join('') + '</details>' : '') +
          (d.reorders_not_asked && d.reorders_not_asked.OPTED_OUT
            ? '<p class="sub">' + d.reorders_not_asked.OPTED_OUT + ' past customer' + (d.reorders_not_asked.OPTED_OUT === 1 ? '' : 's') +
              ' asked not to be texted about reorders.</p>' : '') +
          (sup.length ? '<details class="det"><summary>Not sending · ' + sup.length + '</summary>' +
            sup.map(function (s) { return '<p class="rowcard-meta">' + esc(s.customer_name || s.customer || 'Customer') + ' · ' +
              esc(MSGQ_TYPE[s.type] || s.type) + ' · ' + esc(s.why || '') + '</p>'; }).join('') + '</details>' : '') +
          '<details class="det" id="msgqHistory"><summary>Sent and skipped, last 7 days</summary><div id="msgqHistoryBody">' +
            '<p class="empty">Loading…</p></div></details>' +
        '</section>';
      var hd = el('msgqHistory');
      if (hd) hd.addEventListener('toggle', function () { if (hd.open) loadMessageHistory(); });
      watchMsgqTexts();
      /* LAND WHERE THE TAP WAS ABOUT: the reorder rows for the reorder reminder; otherwise put the
         scroll back where it was, so working down the list never jumps to the top. */
      if (state.msgLand === 'REORDER') {
        state.msgLand = null;
        var first = document.querySelector('#msgqList [data-type="REORDER"], #msgqList [data-type="REORDER_FOLLOW_UP"]');
        if (first) { first.setAttribute('data-landed', '1'); try { first.scrollIntoView({ block: 'start' }); } catch (e) { /* cosmetic */ } }
      } else if (keepY) {
        try { window.scrollTo(0, keepY); } catch (e) { /* cosmetic */ }
      }
    }).catch(function (err) {
      if (el('msgqList')) el('msgqList').innerHTML = '<section class="card"><p class="err">Could not load: ' + esc(err.message) + '</p></section>';
    });
  }
  function loadMessageHistory() {
    return api('/operator/messages?view=history').then(function (h) {
      var box = el('msgqHistoryBody');
      if (!box) return;
      var line = function (r, verb) {
        return '<p class="rowcard-meta">' + esc(r.customer || 'Customer') + ' · ' + esc(String(r.type || '').replace(/_/g, ' ').toLowerCase()) +
          ' · ' + verb + ' by ' + esc(msgqWho(r.by)) + ' ' + esc(niceStamp(r.at)) + (r.why ? ' · ' + esc(r.why) : '') + '</p>';
      };
      box.innerHTML = ((h.sent || h.sent_today || []).map(function (r) { return line(r, 'sent'); }).join('') +
        (h.skipped || []).map(function (r) { return line(r, 'skipped'); }).join('')) || '<p class="empty">Nothing sent or skipped yet.</p>';
    }).catch(function (err) { var box = el('msgqHistoryBody'); if (box) box.innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }
  /* AN OPENED MESSAGE IS NEVER CLIPPED: refit on width, rotation and text-size changes (the same
     reasoning as the old follow-up sheet's fitFollowUpMessages, which watched its sheet). */
  var msgqObserver = null;
  function fitMsgqTexts() {
    var boxes = document.querySelectorAll('.msgq-more:not([hidden]) .msgq-text');
    for (var i = 0; i < boxes.length; i++) {
      boxes[i].style.height = 'auto';
      boxes[i].style.height = (boxes[i].scrollHeight + 2) + 'px';
    }
  }
  function watchMsgqTexts() {
    if (typeof ResizeObserver !== 'function') return;
    var host = el('msgqList');
    if (!host) return;
    if (msgqObserver) msgqObserver.disconnect();
    var fitting = false;
    msgqObserver = new ResizeObserver(function () {
      if (fitting) return;
      fitting = true; fitMsgqTexts(); setTimeout(function () { fitting = false; }, 0);
    });
    msgqObserver.observe(host);
  }
  window.addEventListener('resize', function () { if (document.querySelector('.msgq-text')) fitMsgqTexts(); });
  function msgqItem(key) {
    return ((state.msgq && state.msgq.items) || []).filter(function (i) { return i.key === key; })[0] || null;
  }
  function msgqTextOf(it) {
    var box = el('msgqText_' + it.key);
    return box ? box.value : (it.draft || '');
  }
  /* Coming back to the same list after OPEN THE DAY puts it back where it was; a different list (or
     the reorder reminder, which lands on its rows) starts at the top. */
  function openMessages(filter) {
    if ((filter || '') !== (state.msgFilter || '') || filter) state.msgqKeepY = null;
    var back = state.msgqKeepY;
    state.msgFilter = filter || '';
    state.msgLand = filter || null;
    state.screen = 'messages';
    if (back === null || back === undefined) window.scrollTo(0, 0);
    render();
  }
  /* I SENT IT, recorded by the endpoint that owns that kind of message. Already sent by the other
     owner reads as such, with who and when, and the row leaves both lists. */
  function msgqRecordSent(it, text) {
    /* Sending a reorder ask the owner had not approved yet IS the approval: approve, then record. */
    var approveFirst = it.type === 'REORDER' && it.reorder_state === 'ELIGIBLE'
      ? api('/operator/repeat-revenue', { method: 'POST', body: { id: it.reorder_id, action: 'APPROVE' } })
      : Promise.resolve();
    var call = MSGQ_DAY_AFTER[it.type]
      ? api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, type: MSGQ_DAY_AFTER[it.type],
          body_text: text, confirm_sent: true, channel: 'SMS' } })
      : approveFirst.then(function () { return api('/operator/repeat-revenue', { method: 'POST', body: { id: it.reorder_id,
          action: it.type === 'REORDER_FOLLOW_UP' ? 'FOLLOW_UP_SENT' : 'SENT', text: text } }); });
    return call.then(function (r) {
      toast(r && r.already ? 'Already recorded as sent' + (r.by ? ' by ' + msgqWho(r.by) : '') : 'Recorded as sent');
      return loadMessages();
    }).catch(function (e) { toast('Not recorded: ' + e.message); loadMessages(); });
  }
  function msgqConfirmSent(it, text) {
    openConfirm({
      title: 'Did you send it?',
      body: 'Send it from your own phone, then say so here. That is what takes it off the list for Lyle and Bray both.',
      confirmLabel: 'YES, I SENT IT'
    }, function () { return msgqRecordSent(it, text); });
  }
  function msgqAction(act, t) {
    var key = t.getAttribute('data-key');
    var it = msgqItem(key);
    if (act === 'msgq-all') { openMessages(''); return true; }
    if (!it) { if (act.indexOf('msgq-') === 0) { toast('That message is no longer on the list'); loadMessages(); return true; } return false; }
    if (act === 'msgq-expand') {
      var row = t.closest('.msgq-row');
      var more = row && row.querySelector('.msgq-more');
      if (more) {
        more.hidden = !more.hidden; t.setAttribute('aria-expanded', more.hidden ? 'false' : 'true'); t.textContent = more.hidden ? 'MORE' : 'LESS';
        /* The whole message, never clipped mid-sentence: the box grows to its words. */
        var box = more.querySelector('.msgq-text');
        if (box && !more.hidden) { box.style.height = 'auto'; box.style.height = (box.scrollHeight + 2) + 'px'; }
      }
      return true;
    }
    if (act === 'msgq-day') {
      state.msgqKeepY = window.scrollY || 0;
      if (it.delivery_date) adoptRouteDate(it.delivery_date);
      state.screen = 'routes'; render(); return true;
    }
    if (act === 'msgq-fix-name') { openOrderSheet(it.order_id); return true; }
    if (act === 'msgq-call') { if (it.phone) window.location.href = 'tel:' + String(it.phone).replace(/[^0-9+]/g, ''); return true; }
    if (act === 'msgq-open') {
      var src = Object.assign({}, it.source || {});
      if (it.owner_edit) src.suggested_text = it.draft;
      state.msgQueue = []; state.msgQueueTotal = 0;
      openMessageSheet(src); return true;
    }
    if (act === 'msgq-approve') {
      api('/operator/repeat-revenue', { method: 'POST', body: { id: it.reorder_id, action: 'APPROVE' } })
        .then(function (r) { toast((r && r.already) ? 'Already approved' : 'Approved. Now TEXT it from your phone'); loadMessages(); })
        .catch(function (e) { toast(e.message); });
      return true;
    }
    if (act === 'msgq-text') {
      /* Copies the words (brought up to date with any edit in the box) and opens Google Voice; the question that
         records the send is put up for when he comes back. Nothing is recorded by opening Google Voice. */
      var text = msgqTextOf(it);
      var afterText = function () {
        if (it.type === 'ACK' || it.type === 'DAY_BEFORE' || it.type === 'DAY_BEFORE_UPDATE') {
          /* A promise is recorded with its window: the send sheet asks I SENT IT and reads it. */
          var src = Object.assign({}, it.source || {});
          src.suggested_text = text;
          state.msgQueue = []; state.msgQueueTotal = 0;
          openMessageSheet(src);
        } else msgqConfirmSent(it, text);
      };
      /* The two-step sheet (number, then message) comes first; the question that records the send follows it, and only
         if the message was actually copied and Google Voice opened. */
      if (phoneWords(it.phone)) {
        textInGoogleVoice(text, it.phone, it.display_name || it.customer_name || it.customer_first_name || it.first_name || null)
          .then(function (went) { if (went) afterText(); });
      } else { copyText(text, 'No number on file, copied instead'); setTimeout(afterText, 300); }
      return true;
    }
    if (act === 'msgq-copy') {
      var ct = msgqTextOf(it);
      copyText(ct);
      if (it.type === 'ACK' || it.type === 'DAY_BEFORE' || it.type === 'DAY_BEFORE_UPDATE') return true;
      msgqConfirmSent(it, ct);
      return true;
    }
    if (act === 'msgq-sent') { msgqConfirmSent(it, msgqTextOf(it)); return true; }
    if (act === 'msgq-save' || act === 'msgq-keep' || act === 'msgq-rebuild') {
      var action = act === 'msgq-save' ? 'EDIT' : (act === 'msgq-keep' ? 'KEEP' : 'REBUILD');
      api('/operator/messages', { method: 'POST', body: { key: it.key, action: action, text: msgqTextOf(it) } })
        .then(function () { toast(action === 'EDIT' ? 'Your words are saved for Lyle and Bray both' : (action === 'KEEP' ? 'Kept your edit' : 'Rebuilt from today’s facts')); loadMessages(); })
        .catch(function (e) { toast(e.message); loadMessages(); });
      return true;
    }
    if (act === 'msgq-skip') {
      openSheet({
        title: 'Skip this follow-up?',
        subtitle: 'It stays on the record with your reason. Nothing is deleted.',
        okLabel: 'SKIP IT', focus: '#fuSkipWhy',
        body: fieldHtml('fuSkipWhy', 'Why are you skipping it?', '', { textarea: true, rows: 3 }),
        onSave: function () {
          var why = val('fuSkipWhy');
          if (!why) { toast('A reason is required'); return Promise.reject(new Error('reason required')); }
          return api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, skip: true, reason: why } })
            .then(function () { toast('Skipped, the reason is on the record'); loadMessages(); });
        }
      });
      return true;
    }
    if (act === 'msgq-rv') {
      /* The review request's two non-sends: they have reviewed us, or not now (held until tomorrow). */
      var rv = t.getAttribute('data-rv');
      api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, review: rv } })
        .then(function () { toast(rv === 'ALREADY_REVIEWED' ? 'Recorded. A thank-you is next' : 'Held until tomorrow'); loadMessages(); })
        .catch(function (e) { toast(e.message); });
      return true;
    }
    if (act === 'msgq-rr') {
      var rr = t.getAttribute('data-rr');
      var words = { SKIP: 'Skipped for this season', HOLD: 'On hold', STOP: 'They will not be texted again' };
      api('/operator/repeat-revenue', { method: 'POST', body: { id: it.reorder_id, action: rr } })
        .then(function (r) { toast(words[rr] || (r && r.note) || 'Saved'); loadMessages(); })
        .catch(function (e) { toast(e.message); });
      return true;
    }
    return false;
  }

  /* =========================================================================
     NOW — "WHAT'S GOING ON NOW" (ops-lane-1; driver-location-1's WHERE ARE THE TRUCKS as a tab)

     Owner, 10/5: "it should be able to be a whole tab in HSF, like 'See what's going on now'."
     One screen, the drivers on today's routes, in the order a person asks: what is he doing, is he
     moving, what is next, how far along is he, where is he. The map is drawn when a street map is
     configured; without one the list is the screen and every position opens in Maps. Tap a driver
     for his trail and his day so far. Nobody out today: one calm line and the next delivery day.

     STATUS ONLY WHEN WRONG (owner UX rule). A phone reporting normally gets one quiet "Seen just
     now"; a phone that went quiet gets the loud line, and the server says why in plain words.
     NEVER A STALE DOT THAT LOOKS LIVE: a position that is not current is labelled as the last one,
     with its time. Live Driver 4.20.0 never says when its app leaves the screen, so for its phones
     the screen never claims "app closed" — it says "No update since ... App closed or no signal."

     REFRESHES ITSELF every 30 seconds while it is open and in view, and only then (one ticker).
     ========================================================================= */
  var nowMap = null;
  function nowDay() { return state.nowDate || HSFBusinessDate.today(); }
  function renderNow() {
    var date = nowDay();
    var drv = state.nowDriver || null;
    el('main').innerHTML =
      '<div class="dayhead now-head">' +
        (drv ? '<button type="button" class="btn btn--quiet btn--sm backlink" data-act="now-back">← Now</button>' : '') +
        '<h1 class="dayhead-title" id="nowTitle">' + (drv ? 'His day so far' : 'What’s going on now') + '</h1>' +
        '<div class="dayhead-tools">' +
          '<span class="sub" id="nowWhen">' + esc(date === HSFBusinessDate.today() ? 'Today' : satDateWords(date)) + '</span>' +
          '<button type="button" class="dayhead-refresh" data-act="now-refresh">Refresh</button>' +
        '</div>' +
      '</div>' +
      '<section class="card trk-mapcard" id="nowMapCard" hidden><div class="trk-map" id="nowMap"></div></section>' +
      '<div id="nowList"><section class="card"><p class="empty">Finding the trucks…</p></section></div>' +
      '<p class="sub trk-foot" id="nowFoot" hidden></p>';
    nowMap = null;
    loadNow();
  }

  /* ONE TICKER, NOT A CHAIN OF TIMEOUTS. A chain re-armed by each answer stops for good the first
     time an answer is lost, overtaken by a newer one, or arrives while a sheet is open; on a phone
     at the edge of signal that is exactly when Lyle is looking. The ticker runs once a second while
     NOW is on the screen and asks again when the last ask is refresh_seconds old (30), and only
     while the page is in view and nothing is open over it. Answers carry a sequence number, so an
     older answer that arrives late never paints over a newer one. */
  var nowTick = null, nowSeq = 0, nowLastAsk = 0;
  function ensureNowTicker() {
    if (nowTick) return;
    nowTick = setInterval(function () {
      if (state.screen !== 'now' || !el('nowList')) { clearInterval(nowTick); nowTick = null; return; }
      if (document.visibilityState !== 'visible' || overlayOpen()) return;
      var every = Math.max(15, Number(state.nowData && state.nowData.refresh_seconds) || 30) * 1000;
      if (Date.now() - nowLastAsk >= every) loadNow();
    }, 1000);
  }
  function loadNow() {
    var seq = ++nowSeq;
    nowLastAsk = Date.now();
    ensureNowTicker();
    var date = nowDay();
    return api('/operator/where-trucks?date=' + encodeURIComponent(date)).then(function (d) {
      if (seq !== nowSeq || state.screen !== 'now' || !el('nowList')) return;
      state.nowData = d;
      paintNow(d);
    }).catch(function (err) {
      if (seq !== nowSeq) return;
      var box = el('nowList');
      if (box) box.innerHTML = '<section class="card"><p class="err">Could not load the drivers: ' + esc(err.message) + '</p></section>';
    });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && state.screen === 'now' && el('nowList')) loadNow();
  });

  /* "10:42 AM" on the business clock (HSFBusinessDate.clock gives Georgia's HH:MM): the one policy,
     never a second spelling of the timezone here. */
  function nowClock(iso) {
    var t = Date.parse(iso || '');
    if (!isFinite(t)) return '';
    var hm = String(HSFBusinessDate.clock(t) || '').split(':');
    var h = Number(hm[0]) % 24, m = hm[1];   // hour12:false can say "24" at midnight
    if (!isFinite(h) || !m) return '';
    return ((h + 11) % 12 + 1) + ':' + m + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function nowMapsLink(p) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.lat + ',' + p.lng);
  }
  /* LIVE and a few minutes old are normal: one quiet line. Anything else is said out loud. */
  function nowSeenIsNormal(seen) { return seen && (seen.state === 'LIVE' || seen.state === 'AGING'); }
  function nowSeenHtml(seen) {
    if (!seen || !seen.says) return '';
    if (nowSeenIsNormal(seen)) return '';
    var cls = seen.state === 'FINISHED' || seen.state === 'NOT_STARTED' || seen.state === 'WAITING' ? 'pill--quiet' : 'pill--bad';
    return '<p class="trk-seenline"><span class="pill ' + cls + ' trk-seen" data-seen="' + esc(seen.state) + '">' + esc(seen.says) + '</span></p>';
  }

  function nowDriverHtml(d, opts) {
    var detail = !!(opts && opts.detail);
    var act = d.activity || {};
    var since = act.since && act.code !== 'NOT_STARTED' ? nowClock(act.since) : '';
    var pos = d.position;
    var normal = nowSeenIsNormal(d.seen);
    var left = typeof d.stops_left === 'number' ? d.stops_left : Math.max(0, (d.stops || 0) - (d.stops_done || 0));
    return '<section class="card trk' + (d.seen.live ? '' : ' trk--stale') + '" data-driver="' + esc(d.driver_id) +
        '" data-seen="' + esc(d.seen.state) + '" data-motion="' + esc((d.motion && d.motion.state) || '') +
        '" data-activity="' + esc(act.code || '') + '" data-app="' + esc(d.seen.app_visibility || '') + '">' +
      (detail
        ? '<h2 class="trk-name">' + esc(d.driver_name) + '</h2>'
        : '<button type="button" class="trk-open" data-act="now-driver" data-id="' + esc(d.driver_id) + '">' +
            '<strong class="trk-name">' + esc(d.driver_name) + '</strong><span class="trk-go" aria-hidden="true">›</span></button>') +
      nowSeenHtml(d.seen) +
      (act.says ? '<p class="trk-act"><strong>' + esc(act.says) + '</strong>' +
        (since ? ' <span class="sub">since ' + esc(since) + '</span>' : '') + '</p>' : '') +
      (d.motion && d.motion.says ? '<p class="trk-motion">' + esc(d.motion.says) + '</p>' : '') +
      (d.next ? '<p class="sub trk-next">Next: stop ' + d.next.stop_number +
        (d.next.customer_name ? ' · ' + esc(d.next.customer_name) : '') +
        (d.next.eta ? ' · <strong>about ' + esc(d.next.eta) + '</strong>' + (d.next.eta_basis === 'ESTIMATE' ? ' (estimated)' : '') : '') +
        (d.next.planned ? ' · planned ' + esc(d.next.planned) : '') + '</p>' : '') +
      (d.stops ? '<p class="sub trk-count">' + d.stops_done + ' delivered · ' + left + ' left</p>' : '') +
      ((normal || pos) ? '<p class="sub trk-pos">' +
          (normal ? '<span class="trk-seenok">' + esc(d.seen.says) + '</span>' + (pos ? ' · ' : '') : '') +
          (pos ? '<a class="linkbtn--tap" href="' + esc(nowMapsLink(pos)) + '" target="_blank" rel="noopener">' +
            (pos.current ? 'Open where he is in Maps' : 'Last position, ' + esc(pos.at_clock || '') + ', in Maps') + '</a>' : '') +
        '</p>' : '') +
      (d.is_practice ? '<p class="sub">Practice run — not counted.</p>' : '') +
      /* A DRIVER WHO HAS NOT LEFT, OR IS LATE, IS ONE TAP FROM A CALL (notify-deeplink-1). */
      (detail && d.driver_phone
        ? '<a class="btn btn--primary btn--big trk-call" data-call="driver" href="tel:' + esc(String(d.driver_phone).replace(/[^0-9+]/g, '')) +
          '">CALL ' + esc(String(d.driver_name || 'THEM').split(' ')[0].toUpperCase()) + '</a>' : '') +
    '</section>';
  }

  /* HIS DAY: the trail and today so far (one tap from his card). History, so the long list of
     positions sits behind one more tap. */
  function nowDayHtml(d) {
    var s = d.summary || {}, says = s.says || {};
    var idle = (s.idle_gaps || []).map(function (g) {
      return '<li>' + esc(g.from_clock || '') + '–' + esc(g.to_clock || '') + ' · ' + g.minutes + ' min' +
        (g.evidence === 'BRACKETED' ? ' (phone quiet in the middle)' : '') +
        ' · <a class="linkbtn--tap" href="' + esc(nowMapsLink(g)) + '" target="_blank" rel="noopener">where</a></li>';
    }).join('');
    var trail = d.trail || [];
    var step = Math.max(1, Math.ceil(trail.length / 40));
    var rows = [];
    for (var i = trail.length - 1; i >= 0; i -= step) rows.push(trail[i]);
    var trailHtml = rows.map(function (p) {
      return '<li>' + esc(nowClock(p.at)) + (typeof p.mph === 'number' ? ' · ' + p.mph + ' mph' : '') +
        ' · <a class="linkbtn--tap" href="' + esc(nowMapsLink(p)) + '" target="_blank" rel="noopener">Maps</a></li>';
    }).join('');
    return '<section class="card trk-daycard" id="nowDay">' +
        '<h2>Today so far</h2>' +
        (s.samples
          ? '<p class="sub" id="nowDaySays">Moving ' + esc(says.moving || '0 min') + ' · stopped ' + esc(says.stopped || '0 min') +
              ' · ' + esc(String(says.miles || 0)) + ' mi' +
              (says.top_mph ? ' · top ' + says.top_mph + ' mph' : '') +
              (says.avg_mph ? ' · average ' + says.avg_mph + ' mph moving' : '') + '</p>' +
            (says.dark ? '<p class="sub">No position for ' + esc(says.dark) + ' (app closed or no signal).</p>' : '') +
            (idle ? '<h3>Stopped 20 min or more</h3><ul class="trk-idle">' + idle + '</ul>' : '')
          : '<p class="sub">No positions from his phone yet today.</p>') +
        (trail.length
          ? '<details class="trk-day" id="nowTrail"><summary>His trail (' + trail.length + ' positions)</summary>' +
              '<ul class="trk-idle">' + trailHtml + '</ul></details>'
          : '') +
      '</section>';
  }

  /* THE DELIVERY MORNING FROM THE PLAN (owner-review-train-3): who comes first, who reloads, who leaves when,
     who returns when, in the sent plan's own words. One quiet card above the trucks; no new screen. */
  function nowPlanHtml(d) {
    var plan = d && d.is_today && d.day_plan;
    if (!plan || !plan.length) return '';
    return '<section class="card trk-plan" id="nowPlan" data-now-plan><h2>Today\u2019s plan</h2>' +
      '<p class="sub">First at the barn: <strong>' + esc(plan[0].first_name) + '</strong>' + (plan[0].barn_at ? ' ' + esc(plan[0].barn_at) : '') + '.</p>' +
      '<ul class="cycle-plan">' + plan.map(function (l) {
        return '<li data-driver="' + esc(l.driver_id) + '"><strong>' + esc(l.first_name) + '</strong> ' +
          (l.barn_at ? 'barn ' + esc(l.barn_at) : '') + (l.out_at ? ' \u00b7 leaves ' + esc(l.out_at) : '') +
          (l.reloads || []).map(function (r) { return ' \u00b7 reloads ' + esc(r.at || '?') + (r.place ? ' at ' + esc(r.place) : '') + (r.out_at ? ', leaves ' + esc(r.out_at) : ''); }).join('') +
          (l.back_at ? ' \u00b7 back ' + esc(l.back_at) : '') + '</li>'; }).join('') + '</ul></section>';
  }

  function paintNow(d) {
    var list = el('nowList'), foot = el('nowFoot');
    var all = (d && d.drivers) || [];
    var drv = state.nowDriver;
    var drivers = drv ? all.filter(function (x) { return x.driver_id === drv; }) : all;
    document.body.setAttribute('data-hsf-now', 'drivers=' + all.length + ';live=' +
      ((d.counts && d.counts.live) || 0) + ';silent=' + ((d.counts && d.counts.silent) || 0) +
      ';map=' + (d.basemap && d.basemap.mode === 'GOOGLE' ? 'GOOGLE' : 'NONE') + ';view=' + (drv ? 'DRIVER' : 'ALL'));
    var w = el('nowWhen');
    if (w) w.textContent = (d.is_today ? 'Today' : satDateWords(d.delivery_date)) + ' · updated ' + nowClock(d.generated_at);
    if (drv && !drivers.length) { state.nowDriver = null; return paintNow(d); }
    if (!all.length) {
      var next = d.next_delivery_day;
      list.innerHTML = '<section class="card card--clear" id="nowCalm"><h2>' +
          (d.is_today ? 'Nobody is on the road today.' : 'Nobody is on the road on ' + esc(satDateWords(d.delivery_date)) + '.') + '</h2>' +
          '<p class="sub" id="nowNext">' + (next ? 'Next delivery day: ' + esc(satDateWords(next)) + '.'
            : 'No delivery day is booked yet.') + '</p></section>';
    } else if (drv) {
      list.innerHTML = nowDriverHtml(drivers[0], { detail: true }) + nowDayHtml(drivers[0]);
    } else {
      list.innerHTML = nowPlanHtml(d) + drivers.map(function (x) { return nowDriverHtml(x); }).join('');
    }
    /* The one honest sentence about web phones, said only when a phone has actually gone quiet. */
    var quiet = drivers.some(function (x) { return ['SILENT', 'APP_CLOSED', 'NO_LOCATION'].indexOf(x.seen.state) !== -1; });
    if (foot) {
      foot.hidden = !quiet;
      foot.textContent = quiet ? ((d.location_kind && d.location_kind.says) || '') : '';
    }
    var card = el('nowMapCard');
    var placed = drivers.filter(function (x) { return x.position || (x.trail && x.trail.length); });
    if (!card) return;
    if (!placed.length || !d.basemap || d.basemap.mode !== 'GOOGLE' || !d.basemap.browser_key || state.nowMapRefused) {
      card.hidden = true;
      return;
    }
    /* A KEY GOOGLE REFUSES (wrong site, billing off) draws Google's own grey error box. That box
       is not a map: hide it and let the list be the screen, every position still opens in Maps. */
    window.gm_authFailure = function () {
      state.nowMapRefused = true;
      var c = el('nowMapCard'); if (c) c.hidden = true;
    };
    /* SHOWN ONCE IT HAS DRAWN: a map still loading, or refused, must not push the drivers down. */
    loadGoogleMaps(d.basemap.browser_key).then(function (gm) {
      if (!el('nowMapCard') || state.screen !== 'now' || state.nowMapRefused) return;
      card.hidden = false;
      drawNowMap(gm, drivers, !!drv);
      setTimeout(function () {
        var c = el('nowMapCard');
        if (c && c.querySelector('.gm-err-container')) { state.nowMapRefused = true; c.hidden = true; }
      }, 2500);
    }).catch(function () { card.hidden = true; });
  }

  function drawNowMap(gm, drivers, oneDriver) {
    var host = el('nowMap');
    if (!host) return;
    if (!nowMap || nowMap.host !== host) {
      nowMap = { host: host, map: new gm.Map(host, { zoom: 11, center: { lat: 34.2, lng: -84.14 },
        mapTypeControl: false, streetViewControl: false, fullscreenControl: false, gestureHandling: 'greedy' }),
        shapes: [], fitted: false };
    }
    nowMap.shapes.forEach(function (sh) { sh.setMap(null); });
    nowMap.shapes = [];
    var bounds = new gm.LatLngBounds();
    drivers.forEach(function (dv, i) {
      var colour = LANES[i % LANES.length];
      /* The trail is his day: on the one-driver screen always, on the overview faintly. */
      if (dv.trail && dv.trail.length > 1) {
        nowMap.shapes.push(new gm.Polyline({ map: nowMap.map, path: dv.trail.map(function (p) { return { lat: p.lat, lng: p.lng }; }),
          strokeColor: colour, strokeOpacity: oneDriver ? 0.85 : 0.45, strokeWeight: oneDriver ? 4 : 3 }));
        dv.trail.forEach(function (p) { bounds.extend(p); });
      }
      if (dv.position) {
        var first = String(dv.driver_name || '').split(' ')[0];
        var stale = !dv.position.current;
        var here = new gm.LatLng(dv.position.lat, dv.position.lng);
        nowMap.shapes.push(new gm.Marker({ map: nowMap.map, position: here, title: dv.driver_name + ' — ' + (dv.seen.says || ''),
          label: { text: first, color: stale ? colour : '#ffffff', fontSize: '12px', fontWeight: '700' },
          icon: driverPillIcon(gm, first, colour, stale), opacity: stale ? 0.85 : 1 }));
        bounds.extend(here);
      }
    });
    if (!nowMap.fitted && !bounds.isEmpty()) { nowMap.map.fitBounds(bounds, 40); nowMap.fitted = true; }
  }
  /* Read-only test hook: the day card the app draws, so a suite can check ON THE ROAD's link. */
  window.__hsfCycleCard = function (c) { return cycleCardHtml(c, null, null); };

  /* ONE THING ON THE SCREEN, THE REST ON ITS OWN PAGE (owner-review-train-3, owner 2026-10-08: "only the most
     important item takes the screen; the rest is one line, N more, that opens a separate page").

     renderToday() still draws every card, in the same boxes, so nothing is lost and every data-act is where it
     always was. This decides which one is the lead and which page shows what:
       lead page   the first item that needs a person (urgent, the day card, the money / problem cards, the
                   readiness card, in that order), then ONE line: "N more things".
       more page   every other item, the day's status and Recent changes, behind a back button in the header.
     Nothing is removed from the DOM; the page not being shown is display:none (.today-off). */
  function applyTodayPage() {
    var main = el('main');
    if (!main || !el('needsBody') || state.screen !== 'today') return;
    var q = function (sel) { return [].slice.call(main.querySelectorAll(sel)); };
    var actions = q('#urgentBody .exc')
      .concat(q('#cycleBody > .card--cycle:not(.cycle-line)'))
      .concat(q('#cycleBody > .cycle-folded > .exc'))
      .concat(q('#needsBody .exc'))
      .concat(q('#preflightBody > *'));
    var clear = q('#cycleBody > .card--clear');
    var status = q('#cycleBody > .cycle-line').concat(actions.length ? clear : []);
    var lead = actions[0] || clear[0] || null;
    var page = state.todayPage === 'more' ? 'more' : 'lead';
    /* what the "more" page holds: every other item, and the day's own status line when it is not the lead */
    var restCount = (actions.length ? actions.length - 1 : 0) + q('#cycleBody > .cycle-line').length;
    var mark = function (node, isLead, off) {
      node.classList.toggle('today-lead', isLead);
      node.classList.toggle('today-rest', !isLead);
      node.classList.toggle('today-off', off);
    };
    actions.concat(clear).forEach(function (n) {
      var isLead = n === lead;
      mark(n, isLead, page === 'lead' ? !isLead : isLead);
    });
    status.forEach(function (n) { mark(n, false, page === 'lead'); });
    /* A box that holds nothing that is showing is not showing either (its heading would float). */
    q('.card--urgent, .card--needs, .cycle-folded').forEach(function (w) {
      var shown = [].filter.call(w.querySelectorAll('.exc'), function (x) { return !x.classList.contains('today-off'); });
      [].forEach.call(w.querySelectorAll('.exc'), function (x) { x.classList.toggle('exc--first', x === shown[0]); });
      w.classList.toggle('today-off', !shown.length);
    });
    var rb = el('recentBox');
    if (rb) rb.classList.toggle('today-off', page === 'lead');
    var wbx = el('waitingBody');
    if (wbx) wbx.classList.toggle('today-off', page === 'lead');
    var head = el('todayMoreHead');
    if (head) {
      head.classList.toggle('today-off', page !== 'more');
      head.innerHTML = '<h2>' + (restCount ? (restCount === 1 ? '1 more thing' : restCount + ' more things') : 'Nothing else needs you') + '</h2>' +
        '<p class="sub">The one that comes first is back on TODAY.</p>';
    }
    var line = el('todayMore');
    if (line) {
      line.classList.toggle('today-off', page !== 'lead');
      line.innerHTML = '<button type="button" class="today-more-line" data-act="today-more" data-count="' + restCount + '">' +
        '<span class="today-more-label">' + (restCount ? (restCount === 1 ? '1 more thing' : restCount + ' more things') :
          'Recent changes and the day’s status') + '</span><span class="cycle-line-go" aria-hidden="true">›</span></button>';
    }
    paintHeaderChrome();
  }
  function setTodayPage(p) {
    state.todayPage = p === 'more' ? 'more' : 'lead';
    applyTodayPage();
    window.scrollTo(0, 0);
  }

  function renderToday(opts) {
    var today = HSFBusinessDate.today();
    /* QUIET (DP1): the screen already shows TODAY, so it stays until the new answer replaces it —
       no "Loading…" flash, no jump. Only the newest read may paint. */
    var quiet = !!(opts && opts.quiet && el('cycleBody') && el('needsBody'));
    var seq = ++todaySeq;
    var gen = writeGen;
    todayAskedGen = gen;
    if (!quiet) el('main').innerHTML =
      (state.online ? '' :
        '<section class="card"><p class="note-inline"><strong>OFFLINE — WHAT YOU ARE ' +
        'LOOKING AT MAY BE OUT OF DATE.</strong> This is the last thing that loaded. ' +
        'Changes are blocked until you are back on.</p></section>') +
      /* FOUR QUESTIONS, IN THIS ORDER (OCP1, owner direction):
       *   1. what is urgent?   2. what needs me?   3. is the day ready?   4. what routine
       *   work is waiting, and what changed?
       *
       * 5.0H.58 put the day first because TODAY then opened with "46 THINGS NEED YOU" and a
       * wall of identical red buttons. That wall is gone — routine work is queued into one card
       * per kind, and only the first card leads — so the day no longer has to be protected from
       * the list, and the few things that genuinely cannot wait go above both. */
      '<div id="todayMoreHead" class="today-more-head"></div>' +
      '<div id="urgentBody"></div>' +
      /* THE DAY CARD (OS1-C): the one stage, concern and action for the day that matters now. */
      '<div id="cycleBody"></div>' +
      '<div id="needsBody"><section class="card"><p class="empty">Loading…</p></section></div>' +
      /* WHAT DO I DO NOW for Saturday, when it has a next action (5.0H.78). Without one it is a
         status, and it is drawn under Recent changes instead. */
      '<div id="preflightBody"></div>' +
      /* THE ONE LINE THAT OPENS THE REST (owner-review-train-3): everything but the one item on the screen. */
      '<div id="todayMore"></div>' +
      /* THE WAITING BOX (5.0H.120.7): customers HSF is waiting on. On the "N more things" page; empty when nobody is. */
      '<div id="waitingBody" class="today-waiting"></div>' +
      /* VIEW ALL (notify-deeplink-1): the other owner's cards, one tap, and back. */
      '<div id="viewAllBody"></div>' +
      /* ONLY WHAT NEEDS YOU, ABOVE; EVERYTHING ELSE ONE TAP AWAY (today-focus-1, owner rule
         2026-10-05). The day's status, the drivers and their phones, cards that are information
         rather than work, and what changed: all still here, behind one compact link, nothing lost. */
      '<details class="today-recent" id="recentBox"><summary class="today-recent-link" id="recentLink">Recent changes</summary>' +
        '<div id="infoBody"></div>' +
        '<div id="preflightInfo"></div>' +
        '<div id="stageBody"></div>' +
        '<div id="activityBody"></div>' +
      '</details>';

    api('/operator/today?date=' + today + (state.todayViewAll ? '&view=all' : '')).then(function (d) {
      if (seq !== todaySeq || state.screen !== 'today' || !el('cycleBody')) return;
      todayLoadedGen = Math.max(todayLoadedGen, gen);
      state.todayData = d;
      /* FOLDED UNDER THE DAY CARD (OS1-C): the server tagged them; they are drawn inside the card,
         not in the list, and the badge already counts them once. */
      var dayCard = d.saturday && d.saturday.cycle;
      var foldedNeeds = dayCard ? (d.needs_you || []).filter(function (n) { return n.folded_under === 'DAY_CARD' && !n.urgent; }) : [];
      var real = (d.needs_you || []).filter(function (n) {
        return n.severity !== 'INFO' && !n.urgent && foldedNeeds.indexOf(n) < 0; });
      var cycleLeads = !!(dayCard && dayCard.action);
      var quietIfLed = function (html) { return cycleLeads ? demotePrimary(html) : html; };
      /* Cards that are information, not work, go under Recent changes (today-focus-1). */
      var infoNeeds = real.filter(function (n) { return !todayCardIsAction(n); });
      real = real.filter(function (n) { return infoNeeds.indexOf(n) < 0; });
      foldedNeeds = foldedNeeds.filter(function (n) {
        if (todayCardIsAction(n)) return true;
        infoNeeds.push(n); return false; });
      /* Folded cards live inside the day card only while it leads; a one-line day keeps them in the list. */
      if (!cycleLeads) { real = real.concat(foldedNeeds); foldedNeeds = []; }
      /* THE FEW THINGS THAT CANNOT WAIT FOR THE LIST (OCP1): a promise about to be missed, a
         driver who dropped out, orders not arriving. Each shown in full, above everything. */
      var urgent = (d.needs_you || []).filter(function (n) { return n.urgent; });
      el('urgentBody').innerHTML = urgent.length
        ? '<section class="card card--urgent"><h2>' + (urgent.length === 1 ? 'Urgent' : urgent.length + ' urgent') + '</h2>' +
            urgent.map(todayExceptionHtml).join('') + '</section>'
        : '';
      loadActivityPeek();

      /* ONE MONEY EXCEPTION, NOT ONE PER PAYMENT.

         Money obligations arrive one per customer. Six unpaid deliveries is one
         job — open MONEY and work through it — not six cards that push the
         truck problem off the screen. */
      /* WAGES ARE NOT UNPAID DELIVERIES (MB1). The old test matched any title containing
         "owed", so "BOWMAN IS OWED $104" was swept into the money pile and the collapsed card
         announced "2 deliveries have not been paid for" — about a driver HSF owes, not a
         customer who owes HSF. Cash still with a driver, meanwhile, matched nothing and sat
         outside as its own card. Both are decided by type now, not by a word in a sentence. */
      var CUSTOMER_MONEY = { MONEY_UNPAID: 1, MONEY_MISMATCH: 1, VERIFY_PAYMENT: 1,
        FOLLOW_UP_UNPAID: 1, PAYMENT_NEEDS_VERIFICATION: 1, PROBLEM_UNPAID: 1,
        PROBLEM_PAYMENT_MISMATCH: 1, PROBLEM_PAYMENT_UNVERIFIED: 1, MONEY_DATA_QUESTION: 1,
        CASH_WITH_DRIVER: 1 };
      var moneyOnes = real.filter(function (n) {
        return !!CUSTOMER_MONEY[String(n.obligation_type || n.type || '')];
      });
      var others = real.filter(function (n) { return moneyOnes.indexOf(n) < 0; });

      /* A LIST, not a string, so the first one can lead and the rest can be
         put behind a tap. Money goes last on purpose: it is real work, and it
         is never the thing that stops a Saturday leaving the barn. */
      /* ONE BIG "REVIEW THAT DAY", however many days wait (P2R-FINAL). The oldest
         unsettled day is the primary; any others keep their button, demoted, so
         the screen never offers several competing primaries. */
      todayPrimaryReview = others.filter(function (n) { return n.obligation_type === 'DAY_REVIEW'; })
        .map(function (n) { return String(n.entity_id); }).sort()[0] || null;
      var cardList = others.map(function (n) { return quietIfLed(todayExceptionHtml(n)); });

      if (moneyOnes.length) {
        /* One sentence for however many money problems there are, and it counts problems
           rather than claiming they are all the same kind (MB1). */
        var moneyHeadline = moneyOnes.length === 1 ? moneyOnes[0].title
          : moneyOnes.length + ' things about the money need you';
        cardList.push(exceptionCard(
          esc(moneyHeadline),
          moneyOnes.length === 1 ? esc(moneyOnes[0].detail || '')
            : 'They are all on the money screen, worst first.',
          'Money that is owed does not chase itself.',
          quietIfLed('<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-main="1" data-act="go-money">OPEN THE MONEY SCREEN</button>' +
          '</div>'),
          /* A payment alert lands on the one money card (notify-lyle-1). */
          moneyOnes.reduce(function (a, m) { return a.concat(m.card_keys || []); }, [])));
      }

      var n = others.length + (moneyOnes.length ? 1 : 0);
      var sat = d.saturday;

      /* THE DAY CARD, OR ITS ONE LINE (today-focus-1). With an action for this person it is the
         card that leads. Without one ("ON THE ROAD", "Waiting on Bray", "NOTHING BOOKED") it was a
         big card whose headline could not be tapped; it is now one line that says where the day is
         and who acts next, and the whole line opens that day. */
      var nothing = !n && !urgent.length && !cycleLeads;
      var nextLine = todayNextLineHtml(dayCard, sat, !nothing);
      el('cycleBody').innerHTML = nothing
        ? '<section class="card card--clear"><h2>Nothing needs you right now.</h2>' + nextLine + '</section>'
        : (cycleLeads
          ? (n ? '' : '<h2 class="today-count">One thing needs you</h2>') +
            cycleCardHtml(dayCard, d.saturday.cycle_also, foldedNeeds.map(function (x) { return demotePrimary(todayExceptionHtml(x)); }))
          : nextLine);

      /* ONE DOMINANT OBLIGATION (5.0H.58, Phase 4).
       *
       * Every card carried its own red primary button, so a morning with forty
       * outstanding acknowledgements was forty red buttons of equal weight and
       * no way to tell which one mattered. The first one leads; the rest are
       * behind a tap, still one tap away, and still counted honestly. */
      /* ONE ITEM ON THE SCREEN (owner-review-train-3, replacing today-focus-1's "up to three on sight"): every
         card is drawn, and applyTodayPage() shows the first and puts the rest on the "N more things" page. */
      var first = cardList.join('');
      el('needsBody').innerHTML = n
        ? '<section class="card card--needs">' +
            '<h2>' + (n === 1 ? 'One thing needs you' : n + ' things need you') + '</h2>' +
            first +
            (d.needs_more_approvals
              ? '<p class="note-inline"><strong>' + d.needs_more_approvals +
                ' more waiting on you.</strong> Clear these, and the next ones appear.</p>' : '') +
            (d.needs_more ? '<p class="sub">and ' + d.needs_more +
              ' more — work through these first.</p>' : '') +
          '</section>'
        : '';
      el('infoBody').innerHTML = infoNeeds.length
        ? '<section class="card card--info"><h2>For your information</h2>' +
            infoNeeds.map(function (x) { return todayExceptionHtml(x); }).join('') + '</section>'
        : '';
      todayRecentCount.info = infoNeeds.length;
      paintRecentLink();
      var vaBox = el('viewAllBody');
      if (vaBox) {
        var otherName = d.other_owner === 'BRAY' ? 'Bray' : (d.other_owner === 'OPERATOR' ? 'Lyle' : '');
        vaBox.innerHTML = otherName && (d.view_all || d.other_owner_count)
          ? '<p class="sub viewall" id="viewAllLine">' + (d.view_all
              ? 'Showing everything, including ' + esc(otherName) + '\u2019s. '
              : esc(otherName) + ' has ' + d.other_owner_count + ' more. ') +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="view-all-toggle">' +
            (d.view_all ? 'BACK TO MINE' : 'VIEW ALL') + '</button></p>'
          : '';
      }
      applyTodayPage();
      loadWaiting(false);
      /* A tapped notification lands on its card (notify-lyle-1). */
      focusAskedCard();

      /* THE DAY PAINTS FIRST (5.0H.78). The one-next-action card needs a
         solved route, so it arrives a moment later and slots in above. A
         screen that appears immediately and fills in one card beats a screen
         that waits for the optimizer. */
      /* A QUIET REFRESH KEEPS THE READINESS CARD UNTIL ITS NEW ANSWER IS IN (ops-lane-1; the DP1
         rule above, which this line broke). The preflight is a solve and takes seconds on a slow
         machine; emptying its box first made the card Lyle is reading vanish every 2.5 s while
         staffing was being worked out (rc-ops-2 round 2, saturday-readiness-hotfix: "no card"; the
         same on live main with a slow solve). Kept only for the same day, and only when a new
         answer is on its way; an empty answer clears it. The box now stands outside Recent changes
         (today-focus-1), so the old answer is simply left where it is. */
      var pfWillLoad = !!(sat && sat.preflight_available && sat.date);
      var pfBox = el('preflightBody');
      var pfInfoBox = el('preflightInfo');
      var keepPf = quiet && pfWillLoad && pfBox && pfBox.getAttribute('data-date') === sat.date;
      if (pfBox && !keepPf) pfBox.innerHTML = '';
      if (pfInfoBox && !keepPf) pfInfoBox.innerHTML = '';
      if (pfBox) { if (pfWillLoad) pfBox.setAttribute('data-date', sat.date); else pfBox.removeAttribute('data-date'); }
      el('stageBody').innerHTML = quietIfLed(saturdayStageHtml(sat) + driverRowsHtml(sat)) + phoneRowsHtml(sat);
      if (pfWillLoad) {
        api('/operator/saturday-preflight?date=' + encodeURIComponent(sat.date))
          .then(function (r) {
            var pf = r && r.preflight;
            if (!pf) { var gone = el('preflightBody'); if (gone && seq === todaySeq) { gone.innerHTML = ''; applyTodayPage(); } return; }
            if (seq !== todaySeq) return;   /* a newer read is painting; never paint an older answer */
            state.preflight = pf;
            /* With a next action it is work and stands on TODAY; without one it is the day's status,
               under Recent changes (today-focus-1). */
            var box = el(pf.primary_action ? 'preflightBody' : 'preflightInfo');
            var otherBox = el(pf.primary_action ? 'preflightInfo' : 'preflightBody');
            if (otherBox) otherBox.innerHTML = '';
            /* Decided from the TODAY payload before this request was sent, so the emphasis never
               moves under the reader's thumb (OS1-C keeps the 5.0H.78 rule). */
            if (box) box.innerHTML = quietIfLed(preflightHtml(pf));
            /* THE SAME CARD WITH THE SOLVED PLAN (OS1-C). Swapped in only when it is the same day
               at the same stage, so the button the person is reaching for never moves. */
            var pc = r && r.cycle;
            var cb = el('cycleBody');
            /* Only the card that leads is swapped for the solved plan; a day with no action for this person
               stays the one tappable line (today-focus-1; it was turned back into a full card here). */
            if (cycleLeads && pc && dayCard && cb && pc.date === dayCard.date && pc.stage === dayCard.stage &&
                !!pc.action === !!dayCard.action) {
              var oldSec = cb.querySelector('.card--cycle:not(.cycle-line)');
              var fresh = document.createElement('div');
              fresh.innerHTML = cycleCardHtml(pc, d.saturday.cycle_also, []);
              var newSec = fresh.querySelector('.card--cycle');
              if (oldSec && newSec) oldSec.parentNode.replaceChild(newSec, oldSec);
            }
            applyTodayPage();
            /* NOTHING ELSE ON THE SCREEN IS TOUCHED. The day card was already
               drawn with the right emphasis, decided from `preflight_available`
               before this request was even sent — see saturdayStageHtml(). A
               callback that restyles a card the person is already looking at is
               a race with their eye as well as with the test harness. */
          }).catch(function () {
            /* A FAILED READINESS CHECK IS NOT "NO BLOCKERS" (operator-silent-failures-1, B6).
               The box used to stay empty, which looks exactly like a Saturday with nothing wrong. Say
               it could not be checked, and offer the retry. A card from the last good answer stays
               under the line rather than vanishing. */
            var failBox = el('preflightBody');
            if (!failBox || seq !== todaySeq) return;
            var prior = failBox.querySelector('[data-preflight-error]') ? '' : failBox.innerHTML;
            failBox.innerHTML = '<section class="card card--warn" data-preflight-error="1">' +
              '<h2>Could not check Saturday\u2019s readiness.</h2>' +
              '<p class="sub">HSF is not saying it is ready. ' + (prior ? 'What is below is from the last check that worked.' : 'Try again in a moment.') + '</p>' +
              '<button type="button" class="btn btn--primary" data-act="preflight-retry">CHECK AGAIN</button>' +
              '</section>' + prior;
            applyTodayPage();
          });
      }

      /* THE BADGE IS THE SERVER'S NUMBER (5.0H.48B, Part 11).

         This counted the cards that happened to be on the screen, which are
         capped — so the tab said 27 while the endpoint said 58 about the same
         morning, and nothing anywhere defined what the number was allowed to
         include. What needs a person now is a judgement, and judgements belong
         in one place. `n` above still decides the LAYOUT of the cards. */
      /* STAFFING BEING WORKED OUT AGAIN (DP1): the answer is computed after the change that caused it,
         in the background, in about a second. Asked again shortly, a bounded number of times per
         change, so the card that says "updating" is replaced by the answer without a tap. */
      if (dayCard && dayCard.staffing_pending && (state.todayPendingTries || 0) < 4) {
        state.todayPendingTries = (state.todayPendingTries || 0) + 1;
        setTimeout(function () {
          if (state.screen === 'today' && !overlayOpen() && seq === todaySeq) renderToday({ quiet: true, followUp: true });
        }, 2500);
      } else if (!(dayCard && dayCard.staffing_pending)) {
        state.todayPendingTries = 0;
      }
      var badge = el('todayBadge');
      /* NO FALLBACK (5.0H.58, Phase 4). This used to fall back to `n`, the
         number of cards on screen, whenever the server did not send a count —
         which is how a badge ends up showing a backlog of historical records
         instead of work. A badge with nothing authoritative behind it shows
         nothing. */
      var count = (d.action_count === undefined || d.action_count === null) ? 0 : d.action_count;
      if (badge) { if (count) { badge.textContent = count; badge.hidden = false; } else { badge.hidden = true; } }
    }).catch(function (err) {
      /* A quiet re-read that failed leaves the last answer standing, and says nothing over it; the
         next close or change asks again. */
      if (seq === todaySeq) todayAskedGen = todayLoadedGen;
      if (seq !== todaySeq || quiet || !el('needsBody')) return;
      el('needsBody').innerHTML = '<section class="card"><p class="err">' + esc(err.message) + '</p></section>';
    });
  }

  /* One exception, rendered in the one shape. The action set is chosen by what
     the obligation actually supports — a card with a button that cannot finish
     the job is worse than a card with no button. */
  var todayPrimaryReview = null;
  /* A CUSTOMER'S PROMISE AT RISK (OCP1). What is happening, by how much, and — only once the
     forecast is clearly outside the promise — the text to send, written and ready. HSF never
     sends it: the button copies it, and Lyle sends it from his own phone. */
  function promiseRiskHtml(nx) {
    var cu = nx.customer_update;
    var box = cu && cu.text
      /* Shown whole, as text that wraps at any width and any text size — a fixed-height box
         clipped it at 200%. COPY takes it exactly as shown. */
      ? '<p class="sub riskmsg-label">Text for the customer — you send it</p>' +
        '<p class="riskmsg" id="riskmsg_' + esc(nx.route_stop_id) + '">' + esc(cu.text) + '</p>' +
        '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="risk-copy" data-id="' +
            esc(nx.route_stop_id) + '">COPY THE TEXT</button>' +
          /* COPYING IS NOT SENDING (CL1). The draft could only ever be copied, so a person who
             sent it had no way to say so and the same words came back on every refresh. This is
             the separate, deliberate tap that closes the loop. */
          '<button type="button" class="btn" data-act="risk-sent" data-id="' +
            esc(nx.route_stop_id) + '" data-order="' + esc(nx.order_id || '') + '" data-level="' +
            esc(nx.promise_level || '') + '" data-estimate="' + esc(cu.estimate_min || '') +
            '">I SENT IT</button>' +
          (nx.order_id ? '<button type="button" class="btn btn--quiet btn--sm" data-act="order-edit" data-id="' +
            esc(nx.order_id) + '">Open the order</button>' : '') +
        '</div>'
      : (nx.order_id ? '<div class="rowcard-actions"><button type="button" class="btn btn--quiet btn--sm" ' +
          'data-act="order-edit" data-id="' + esc(nx.order_id) + '">Open the order</button></div>' : '');
    /* No usable last name: no words to copy, and the card says why (FIELD RELIABILITY SPRINT 1). */
    if (cu && (cu.reason === 'NAME_REQUIRED' || cu.reason === 'LAST_NAME_NEEDED')) {
      box = '<p class="note-inline note-inline--warn">' + esc(lastNameNeededWords()) + '</p>' + box;
    }
    /* Already told, and still true: say when, instead of offering the same words again. */
    var toldLine = (cu && cu.reason === 'ALREADY_TOLD')
      ? '<p class="sub">\u2713 You told them ' + esc(cu.why || 'already') + '</p>'
      : ((cu && cu.again_because) ? '<p class="sub">' + esc(cu.again_because) + '</p>' : '');
    return '<div class="exc exc--risk exc--' + esc(String(nx.promise_level || '').toLowerCase()) + '"' +
      cardAttr(nx.card_keys) + '>' +
      '<p class="exc-who">' + esc(nx.title) + '</p>' +
      '<p class="exc-what">' + esc(nx.detail || '') + '</p>' + toldLine +
      (nx.recommended_action ? '<p class="exc-why">' + esc(nx.recommended_action) + '</p>' : '') +
      markMainAction(box) + '</div>';
  }

  /* A CARD OPENS WHAT IT IS ABOUT (operator-dead-ends-1, 5.0H.106.6).

     TODAY's cards that block a day or ask for a decision used to be routed by whichever id they
     happened to carry: any card with a driver_id and no specific branch ended on the truck-capacity
     sheet ("SAY WHAT IT CAN CARRY") — a driver whose closeout was open, whose phone was not
     paired, whose training was missing, a stop he left unfinished. A card with an order_id and
     none of those branches opened the order; a card with only a date (a route to approve for
     another day, a make-up delivery, wages owed) had no button at all. Each type below says where
     it goes. Every target already existed; nothing here writes anything by itself.

     Returns the actions HTML, or null when this is not a type decided here (the chain in
     todayExceptionHtml then decides, exactly as before). A type decided here whose id is missing
     returns '' — no button is better than a button for the wrong screen. */
  var DAY_ISO = /^\d{4}-\d{2}-\d{2}$/;
  function isoOf(v) { var d = String(v || '').slice(0, 10); return DAY_ISO.test(d) ? d : ''; }
  function cardDayOf(nx, field) {
    return isoOf(nx[field]) || isoOf(nx.route_date) || isoOf(state.todayData && state.todayData.date);
  }
  /* LAND ON A PLACE THE CARD NAMED. Sections above the target fill in as their reads arrive, so the
     first scroll can be undone by the page growing; once more after they have, and only if the
     person has not scrolled since. */
  function landOn(node) {
    if (!node || !node.scrollIntoView) return false;
    node.setAttribute('data-landed', '1');
    try { node.scrollIntoView({ block: 'start' }); } catch (e) { /* cosmetic */ }
    var y = window.scrollY;
    setTimeout(function () {
      if (document.body.contains(node) && Math.abs(window.scrollY - y) < 2) {
        try { node.scrollIntoView({ block: 'start' }); } catch (e) { /* cosmetic */ }
      }
    }, 900);
    return true;
  }
  function deadBtn(label, act, attrs, quiet) {
    var a = '';
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v !== null && v !== undefined && v !== '') a += ' data-' + k + '="' + esc(v) + '"';
    });
    return '<button type="button" class="btn ' + (quiet ? 'btn--quiet btn--sm' : 'btn--primary') +
      '" data-act="' + act + '"' + a + '>' + label + '</button>';
  }
  function deadRow(btnHtml) { return btnHtml ? '<div class="rowcard-actions">' + btnHtml + '</div>' : ''; }
  function deadEndActions(nx) {
    var t = String(nx.type || ''), ot = String(nx.obligation_type || '');
    if (t === 'STOP_LEFT_UNFINISHED') {
      /* The order's own sheet: it carries RECORD THE DELIVERY, the payment and the move/cancel
         controls, which is where "what happened at this door" is written down. */
      return deadRow(nx.order_id ? deadBtn('RECORD WHAT HAPPENED', 'order-edit', { id: nx.order_id }) : '');
    }
    if (t === 'DRIVER_NOT_TRAINED') {
      return deadRow(nx.driver_id ? deadBtn('OPEN THIS DRIVER', 'roster-open', { id: nx.driver_id }) : '');
    }
    if (t === 'DRIVER_NOT_PAIRED') {
      return deadRow(nx.driver_id ? deadBtn('SEE THEIR PHONE', 'pair-driver', { id: nx.driver_id }) : '');
    }
    if (t === 'DRIVER_CLOSEOUT_OPEN') {
      /* The day, where his deliveries are; and the number to text, because the card's own advice is
         a text to him (day-close.mjs). The number comes from the driver's roster record. */
      var d1 = cardDayOf(nx, 'route_date');
      return (nx.driver_phone
        ? '<p class="sub exc-phone">Their number: <strong>' + esc(nx.driver_phone) + '</strong></p>' : '') +
        deadRow(d1 ? deadBtn('OPEN THE DAY', 'go-routes', { date: d1 }) : '');
    }
    if (t === 'DRIVER_PHONE_NOT_READY' || t === 'DRIVER_PHONE_BROKEN') {
      var d2 = isoOf(nx.for_date) || cardDayOf(nx, 'for_date');
      return deadRow(deadBtn('SEE THE PHONES', 'cycle-phones', { date: d2, driver: nx.driver_id }));
    }
    if (t === 'AVAILABILITY_GAP') {
      var d3 = cardDayOf(nx, 'route_date');
      return deadRow(d3 ? deadBtn('ASK WHO CAN DRIVE', 'outreach-open', { date: d3 }) : '');
    }
    if (t === 'EMPLOYEE_OWED') {
      return deadRow(deadBtn('OPEN PEOPLE TO PAY', 'go-money', { focus: 'pay' }));
    }
    if (t === 'SERVICE_RECOVERY_DUE') {
      return deadRow(nx.service_recovery_id
        ? deadBtn('OPEN THIS MAKE-UP DELIVERY', 'recovery-open', { id: nx.service_recovery_id }) : '');
    }
    if (t === 'HISTORICAL_CLOSEOUT_NEEDED') {
      var d4 = isoOf(nx.business_date);
      return deadRow(d4 ? deadBtn('RECORD THAT DAY', 'more-open', { id: 'manualday', date: d4,
        orders: (nx.order_ids || []).join(',') }) : '');
    }
    if (t === 'OBLIGATION_APPROVE_ROUTE' || t === 'OBLIGATION_REAPPROVE') {
      /* The server names the day (route_date); without it the day view still opens, on the day
         last shown, which is what these cards did on the focus day through the day card. */
      return deadRow(deadBtn('OPEN THAT DAY', 'go-routes', { date: isoOf(nx.route_date) }));
    }
    if (ot === 'GET_TRUCK_INFO') {
      /* entity_type 'driver': entity_id is the driver. */
      return deadRow(nx.entity_id
        ? deadBtn('SAY WHAT IT CAN CARRY', 'fix-truck', { id: nx.entity_id })
        : deadBtn('OPEN DRIVERS &amp; TRUCKS', 'more-open', { id: 'drivers' }, true));
    }
    if (ot === 'TRUCK_CAPACITY_CONCERN') {
      /* entity_id is the TRUCK; the server resolves its driver (truck_driver_id). A truck nobody
         drives has no sheet to open, so it keeps the list. */
      return deadRow(nx.truck_driver_id
        ? deadBtn('SAY WHAT IT CAN CARRY', 'fix-truck', { id: nx.truck_driver_id })
        : deadBtn('OPEN DRIVERS &amp; TRUCKS', 'more-open', { id: 'drivers' }, true));
    }
    return null;
  }
  /* WHAT THE SERVER SAID THE CARD IS FOR (card_action), honoured when it names an action this app has.
     'order-open' is the server's word for the order sheet. Unknown or null: null, and the chain
     goes on. A label is only taken when it is a button's worth of words. */
  function cardActionHtml(nx) {
    var a = String(nx.card_action || '');
    if (!a) return null;
    var label = String(nx.card_action_label || '');
    if (label.length > 30 || /[.:]/.test(label)) label = '';
    var word = function (fallback) { return esc(label || fallback); };
    if (a === 'go-routes') {
      return deadRow(deadBtn(word('OPEN THAT DAY'), 'go-routes',
        { date: isoOf(nx.route_date) || isoOf(nx.delivery_date) }));
    }
    if ((a === 'order-open' || a === 'order-edit') && nx.order_id) {
      return deadRow(deadBtn(word('OPEN THIS ORDER'), 'order-edit', { id: nx.order_id }));
    }
    if (a === 'go-money') return deadRow(deadBtn(word('OPEN THE MONEY SCREEN'), 'go-money', {}));
    if (a === 'recovery-open' && nx.service_recovery_id) {
      return deadRow(deadBtn(word('OPEN THIS MAKE-UP DELIVERY'), 'recovery-open', { id: nx.service_recovery_id }));
    }
    return null;
  }

  /* Every TODAY card about an order carries the REFERRED BY sticker under its first line. */
  function todayExceptionHtml(nx) {
    var html = todayExceptionHtmlInner(nx);
    var oid = nx.order_id || (nx.entity_type === 'order' ? String(nx.entity_id || '').split('|')[0] : null);
    html = oid && referrals[oid] ? html.replace('</p>', '</p><p class="ref-line">' + refBadge(oid) + '</p>') : html;
    var menu = taskMenuHtml(nx.card_keys);
    if (!menu) return html;
    return /<\/div>\s*$/.test(html) ? html.replace(/<\/div>\s*$/, menu + '</div>') : html + menu;
  }

  function todayExceptionHtmlInner(nx) {
    if (nx.type === 'PROMISE_AT_RISK') return promiseRiskHtml(nx);
    var actions = '';
    /* A CARD THAT BLOCKS OR DEMANDS ACTION OPENS WHAT IT IS ABOUT (operator-dead-ends-1, 5.0H.106.6).
       See deadEndActions: the types it knows are decided there, before the chain below, so a card
       about a driver's phone can no longer end up on the truck-capacity sheet. */
    var dead = deadEndActions(nx);
    /* A PHONE THAT PAIRED ITSELF (2026-09-05). The approval tap is gone; the
       control that replaced it is right here, on the card that announced the
       phone, so the owner never has to go looking for a Devices screen. */
    var ot = String(nx.obligation_type || '');
    var tdy = (state.todayData && state.todayData.date) || HSFBusinessDate.today();
    var one = function (cls, act, label, attrs) {
      return '<div class="rowcard-actions"><button type="button" class="btn ' + cls + '" data-act="' + act + '"' +
        (attrs || '') + '>' + label + '</button></div>'; };
    var dateAttr = function (d) { return d ? ' data-date="' + esc(d) + '"' : ''; };
    if (dead !== null) {
      actions = dead;
    } else if (nx.device_id) {
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="revoke-driver-dev" ' +
            'data-id="' + esc(nx.device_id) + '">REVOKE THIS PHONE</button>' +
        '</div>';
    } else if (nx.request_id) {
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="pair-approve" ' +
            'data-id="' + esc(nx.request_id) + '" data-kind="' + esc(nx.kind) + '">APPROVE</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="pair-deny" ' +
            'data-id="' + esc(nx.request_id) + '" data-kind="' + esc(nx.kind) + '">Deny</button>' +
        '</div>';
    } else if (nx.message_type) {
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="msg-open" ' +
            'data-id="' + esc(nx.order_id) + '" data-mtype="' + esc(nx.message_type) + '">REVIEW &amp; SEND</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="msg-handled" ' +
            'data-id="' + esc(nx.order_id) + '" data-mtype="' + esc(nx.message_type) + '">ALREADY HANDLED</button>' +
        '</div>';
    } else if (nx.obligation_type === 'DRIVER_OUTREACH' || nx.obligation_type === 'DRIVER_SHIFT_CHANGED' ||
               nx.obligation_type === 'DRIVER_COMMITMENT_CHANGED') {
      /* BRAY'S DRIVER OUTREACH (DO1): one sheet for the day — who to text, the words, and a fast way
         to record what they said. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="outreach-open" data-date="' +
            esc(String(nx.entity_id || '').split('|')[0]) + '">' +
            (nx.obligation_type === 'DRIVER_OUTREACH' ? 'CONTACT DRIVERS' : 'OPEN DRIVERS FOR THAT DAY') + '</button>' +
        '</div>';
    } else if (nx.queued) {
      /* ONE QUEUE FOR A PER-REVIEW KIND OF WORK (OCP1): the records are on the reviews screen. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="more-open" ' +
            'data-id="reviews">OPEN REVIEWS</button>' +
        '</div>';
    } else if (nx.obligation_type === 'REVIEW_SERVICE_FOLLOW_UP') {
      /* A POOR REVIEW'S REAL REPLY. The ordinary thank-you is a THANK-YOU step of DAY-AFTER TEXTS now (day-after-1). */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="thank-open" ' +
            'data-id="' + esc(nx.entity_id) + '">REVIEW &amp; SEND</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="thank-handled" ' +
            'data-id="' + esc(nx.entity_id) + '">ALREADY HANDLED</button>' +
        '</div>';
    } else if (nx.obligation_type === 'DAY_STAFFING') {
      /* HOW MANY DRIVERS THAT DAY NEEDS (P3, 2026-09-20). Advisory: it opens the day so Lyle can
         see who is confirmed and record an answer. It never messages anybody and never assigns. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="go-routes" ' +
            'data-date="' + esc(nx.entity_id) + '">OPEN THAT DAY</button>' +
        '</div>';
    } else if (ot === 'DRIVER_TRUCK_CHANGE' || ot === 'DRIVER_NEEDS_TRUCK') {
      /* A DRIVER'S TRUCK NOTICE (owner-ux-test-1): that driver's truck sheet, not the list of drivers. */
      var noticeDriver = nx.truck_driver_id || String(nx.entity_id || '').split(':')[0];
      actions = noticeDriver
        ? one('btn--primary', 'fix-truck', ot === 'DRIVER_NEEDS_TRUCK' ? 'ADD THE TRUCK' : 'SET UP THE TRUCK',
            ' data-id="' + esc(noticeDriver) + '"')
        : one('btn--primary', 'more-open', 'OPEN DRIVERS &amp; TRUCKS', ' data-id="drivers"');
    } else if (nx.obligation_type === 'NO_PACKAGE') {
      /* AN ORDER WITH NO PACKAGE (intake-no-package-1). The ready text is on the card; the fix is the
         ordinary order edit, and the card clears itself when the order has a package. */
      actions = (nx.body_text
          ? '<blockquote class="cardtext" data-no-package-text style="margin:8px 0;padding:8px 10px;border-left:3px solid var(--line,#999);white-space:pre-wrap;">' +
              esc(nx.body_text) + '</blockquote>'
          : '') +
        '<div class="rowcard-actions">' +
          (nx.body_text
            ? '<button type="button" class="btn btn--primary" data-act="nopkg-sms" data-id="' + esc(nx.entity_id) + '">TEXT ' +
                esc(String(nx.customer_first_name || 'THEM').toUpperCase()) + '</button>' +
              '<button type="button" class="btn btn--dark" data-act="nopkg-copy" data-id="' + esc(nx.entity_id) + '">COPY TEXT</button>'
            : '') +
          '<button type="button" class="btn ' + (nx.body_text ? 'btn--quiet btn--sm' : 'btn--primary') + '" data-act="order-edit" data-id="' +
            esc(nx.entity_id) + '">OPEN THIS ORDER</button>' +
        '</div>';
    } else if (nx.obligation_type === 'REFERRER_NOT_DRIVING') {
      /* A REFERRED CUSTOMER WHOSE REFERRER IS NOT DRIVING (owner, 10/8). One action: open that day's
         drivers, to ask him. The override ("deliver without him") lives on the day itself. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="outreach-open" data-date="' +
            esc(String(nx.entity_id || '').split('|')[1] || '') + '">OPEN DRIVERS FOR THAT DAY</button>' +
        '</div>';
    } else if (nx.obligation_type === 'CUSTOMER_FOLLOW_UP') {
      /* DAY-AFTER TEXTS: ONE CARD FOR THE WHOLE CATEGORY (P5A card, reshaped P5B; day-after-1).
       *
       * One card, however many deliveries are owed a text, because a list where routine courtesy
       * outnumbers money, staffing and promises at risk stops being a list of what needs doing. It opens
       * the day-after sheet: one customer at a time, the check-in then the review request, a customer HSF
       * has already had to fix first. Bray's card (task-ownership.mjs); Lyle sends from Customer messages. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="dayafter-open">' +
            'SEND DAY-AFTER TEXTS</button>' +
        '</div>';
    } else if (nx.obligation_type === 'ORDER_CORRECTION_PROPOSED') {
      /* A DRIVER SAW SOMETHING DIFFERENT AT THE DOOR (P2R, 2026-09-21).
         The card already says the problem, the evidence, why it matters and
         whether it blocks; the decision is one tap either way. Nothing about the
         order or the money has moved until one of these is pressed. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="correction-decide" ' +
            'data-id="' + esc(nx.entity_id) + '" data-decision="APPROVE">APPROVE</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="correction-decide" ' +
            'data-id="' + esc(nx.entity_id) + '" data-decision="REJECT">REJECT</button>' +
        '</div>';
    } else if (nx.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL') {
      /* THE REPAIR IS ALREADY WORKED OUT; it needs a person because it moves a
         customer between drivers, adds or drops somebody, or cannot keep a
         promise. Opening the day shows it ready to send — no waiting on a
         calculation after the tap. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="go-routes" ' +
            'data-date="' + esc(nx.entity_id) + '">OPEN THE NEW PLAN</button>' +
        '</div>';
    } else if (nx.obligation_type === 'DAY_REVIEW') {
      /* THE DAY-AFTER REVIEW (P1, 2026-09-20). The owner finished a Saturday, opened this screen
         on Sunday morning looking for exactly this, and found nothing — so the one thing this
         card must do is be impossible to miss and open the whole review in one tap. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn ' +
            (String(nx.entity_id) === todayPrimaryReview ? 'btn--primary btn--big' : 'btn--dark') +
            '" data-act="day-review" ' +
            'data-date="' + esc(nx.entity_id) + '">CLOSE OUT THAT DAY</button>' +
        '</div>';
    } else if (nx.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED') {
      /* A LONG-DISTANCE CUSTOMER NEEDS A FEE TEXT (delivery-fee-economics-1; owner 2026-10-08).
         The fee is the policy's: Lyle prices nothing. The card is an alert to text the customer, and
         once the text is sent it is a note that HSF is waiting for an answer, with the five things
         the customer can do. The old ACCEPTED / EDITED / WAIVED sheet is not on this card. */
      var feePhase = nx.fee_phase || 'TEXT';
      var feeWho = esc(String(nx.fee_first_name || 'them').toUpperCase());
      if (feePhase === 'WAITING') {
        /* TODAY-FOCUS RULES (owner-review-train-3): one main action that OPENS the sheet. The five answers
           (SAID YES, SAID NO: THE FEE / THE TOTAL / OTHER, NO ANSWER) live in that sheet, so a tap on the
           card or its headline can open it but can never record an answer. */
        actions = '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-act="fee-text-open" data-id="' +
              esc(nx.entity_id) + '">WHAT DID ' + feeWho + ' SAY</button>' +
          '</div>';
      } else if (feePhase === 'ADDRESS') {
        actions = '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-act="fee-orders">OPEN ORDERS</button>' +
          '</div>';
      } else {
        actions = '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-act="fee-text-open" data-id="' +
              esc(nx.entity_id) + '">TEXT ' + feeWho + '</button>' +
          '</div>';
      }
    } else if (nx.obligation_type === 'SOURCE_STALLED') {
      /* A CRITICAL CARD THAT NAMED AN ACTION AND OFFERED NONE (5.0H.71).
         It told Lyle to use SYNC SOURCES NOW and then left him to find it,
         through MORE, under Data & backup, on the Order sources screen — while
         the card itself was the most urgent thing on the page. Every other
         obligation with a next step already had a button; this one, the one
         that stops orders arriving at all, did not. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="more-open" ' +
            'data-id="sources">OPEN ORDER SOURCES</button>' +
        '</div>';
    } else if (nx.obligation_type === 'MATCH_REVIEWER') {
      /* Deliberately no send action: we do not know who this is, and a button
         here would be pointed at a guess. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="more-open" ' +
            'data-id="reviews">OPEN REVIEWS</button>' +
        '</div>';
    } else if (nx.type === 'CASH_HANDOVER') {
      /* "SILAS IS BACK: CASH HE HANDED YOU? $300": one obvious tap (owner 2026-10-12). CONFIRM takes the amount the card names;
         DIFFERENT AMOUNT asks for the number. It is Lyle's only card from the close-out. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary btn--big" data-act="cash-confirm" data-driver="' + esc(nx.driver_id) +
            '" data-date="' + esc(nx.work_date) + '">CONFIRM</button>' +
          '<button type="button" class="btn btn--quiet" data-act="cash-different" data-driver="' + esc(nx.driver_id) +
            '" data-date="' + esc(nx.work_date) + '" data-first="' + esc(nx.first_name || '') + '">DIFFERENT AMOUNT</button>' +
        '</div>';
    } else if (nx.type === 'BRING_LOAD') {
      /* A LOAD TO BRING WAS A CARD WITH NO BUTTON (today-focus-1): it opens the day it is for. */
      actions = one('btn--primary', 'go-routes', 'OPEN THAT DAY', dateAttr(nx.delivery_date));
    } else if (nx.type === 'CUSTOMER_TIMES_WAITING') {
      /* THE ONE THING THAT RELEASES TOMORROW'S TEXTS (5.0H.79F). Without a
         button this card would be a dead end: it says texts are waiting and
         offers no way to release them. The way is approving tomorrow's route,
         which is on the ROUTES screen. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="go-routes"' +
            (nx.delivery_date ? ' data-date="' + esc(nx.delivery_date) + '"' : '') + '>' +
            'PLAN TOMORROW</button>' +
        '</div>';
    } else if (nx.type === 'TIP_BALANCE_OPEN' && nx.correction_id) {
      /* A CORRECTED TIP LEFT A BALANCE (data-repair-1, B): settle it once the money has moved. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="repair-settle" data-id="' + esc(nx.correction_id) +
            '">SETTLE THIS BALANCE</button>' +
          ((nx.record_ids || [])[0]
            ? '<button type="button" class="btn btn--quiet btn--sm" data-act="repair-tip" data-id="' + esc(nx.record_ids[0]) +
              '">CORRECT RECORD</button>' : '') +
        '</div>';
    } else if (nx.type === 'TIP_LOOKS_WRONG' && (nx.record_ids || [])[0]) {
      /* A TIP THAT CAN FINALLY BE LOWERED (data-repair-1, B). Quiet: it may be right. */
      /* The main action is the money screen, where a tip is worked (today-focus-1); CORRECT RECORD is the
         quiet second button, never the card's main one. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="go-money">OPEN THE MONEY SCREEN</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="repair-tip" data-id="' + esc(nx.record_ids[0]) +
            '">CORRECT RECORD</button>' +
        '</div>';
    } else if (nx.type === 'PAY_HOURS_NEEDED' && nx.hours_driver_id && nx.work_date) {
      /* ONE DRIVER, ONE DAY: the hours sheet itself, not a list to go and find (DP1). */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="dm-hours" data-driver="' +
            esc(nx.hours_driver_id) + '" data-date="' + esc(nx.work_date) + '">ENTER HOURS</button>' +
        '</div>';
    } else if (nx.type === 'RETURN_TIME_REQUIRED') {
      /* RETURN TIME REQUIRED (timekeeping-1 merge): the answer is recorded on MONEY → Needs attention (the
         LABOR TIME NEEDS EVIDENCE row), so the card opens exactly that. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="go-labor-end">RECORD HOW THE DAY ENDED</button>' +
        '</div>';
    } else if (nx.type === 'CHECK_TEXTS') {
      actions = nx.checked_today ? '<p class="sub">Done for today.</p>'
        : '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-act="texts-checked">I CHECKED</button>' +
          '</div>';
    } else if (nx.type === 'REORDERS_DUE') {
      /* REORDER TEXTS DUE (ops-lane-1): on Lyle's and Bray's TODAY; opens the reorder list. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="go-reorders">OPEN REORDER TEXTS</button>' +
        '</div>';
    } else if ((nx.type === 'ROUTE_NOT_STARTED' || nx.type === 'DRIVER_DROPPED_OUT') && nx.driver_id) {
      /* A DRIVER WHO HAS NOT LEFT THE BARN, OR WHO DROPPED OUT (ops-lane-1, notify-lyle-1): the day,
         where his deliveries are — not his truck sheet. Both are what a notification opens. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="go-routes" ' +
            'data-date="' + esc(nx.route_date || (state.todayData && state.todayData.date) || '') + '">OPEN THE DAY</button>' +
        '</div>';
    } else if (cardActionHtml(nx) !== null) {
      /* THE SERVER SAID WHAT THE CARD IS FOR (operator-dead-ends-1). card_action was sent on every
         PROBLEM card and read by nothing: "RE-APPROVE THE ROUTE" opened the order. A known action is
         honoured before anything else is guessed from an id. */
      actions = cardActionHtml(nx);
    } else if (nx.order_id) {
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="order-edit" ' +
            'data-id="' + esc(nx.order_id) + '">OPEN THIS ORDER</button>' +
        '</div>';
    } else if (TODAY_BACK_OFFICE[nx.type]) {
      /* Pay, tips, expenses and the other back-office records that name no order are worked on the
         money screen (today-focus-1); they were cards with no button, or the truck sheet. */
      actions = one('btn--primary', 'go-money', 'OPEN THE MONEY SCREEN');
    }
    /* THERE IS NO "driver_id => the truck sheet" FALLBACK ANY MORE. It was the card of last resort for
       every card that named a driver (a phone, a closeout, a training status, cash, duplicate hours),
       and the sheet it opened is for what a truck can carry. A truck card names its truck above. */
    return exceptionCard(esc(nx.title), esc(nx.detail || ''),
      esc(nx.recommended_action || ''), markMainAction(actions), nx.card_keys);
  }

  /* THE CARD'S MAIN ACTION (today-focus-1). The first button a card offers is the one that opens
     the thing to do, and it is marked so the whole card can be tapped to reach it (the headline
     included) and so a test can ask every card where it goes. Styling is untouched: a card's main
     button may still be drawn quiet when the day card leads (one primary is styling). */
  /* Read-only test hook: the card a TODAY item draws, so a suite can ask every kind of card where its
     main button goes without building every kind of day (today-focus-1). */
  window.__hsfTodayCard = function (nx) { return todayExceptionHtml(nx); };
  function markMainAction(actions) {
    return String(actions || '').replace(/<button type="button" /, '<button type="button" data-main="1" ');
  }
  /* A card with no main action is information, not work: it is listed under Recent changes. */
  function todayCardIsAction(nx) {
    if (nx.urgent || nx.type === 'PROMISE_AT_RISK') return true;
    return /data-main="1"/.test(todayExceptionHtml(nx));
  }
  var TODAY_BACK_OFFICE = { EMPLOYEE_OWED: 1, PAY_HOURS_NEEDED: 1, TIP_LOOKS_WRONG: 1, EXPENSE_NEEDS_DETAIL: 1,
    MANUAL_RECORD_INCOMPLETE: 1, POSSIBLE_DUPLICATE_WORK: 1, TRACKER_SYNC_MISSING: 1,
    HISTORICAL_DELIVERY_NEEDS_CONFIRMATION: 1, MONEY_DATA_QUESTION: 1,
    /* Customer money, when one is drawn on its own (folded under the day card) rather than in the
       one money card: it carried a driver_id and opened the driver's truck. */
    CASH_WITH_DRIVER: 1, MONEY_UNPAID: 1, MONEY_MISMATCH: 1, PAYMENT_NEEDS_VERIFICATION: 1,
    PROBLEM_UNPAID: 1, PROBLEM_PAYMENT_MISMATCH: 1, PROBLEM_PAYMENT_UNVERIFIED: 1,
    OBLIGATION_VERIFY_PAYMENT: 1, OBLIGATION_FOLLOW_UP_UNPAID: 1 };

  /* A TAPPED NOTIFICATION LANDS ON ITS CARD (notify-lyle-1).
   *
   * The push named a card (notify-rules.mjs cardKeyFor); TODAY was asked for, has painted, and now
   * the card is found, shown (a closed "N more" is opened), marked, and its main action — the
   * card's first button, the one the card leads with: the day, the order, the money screen — is
   * opened for him. (ops-lane-1: this is live TODAY, which has no data-main marker; the first
   * button of the card's action row is its main action, as it always has been here.)
   * Only actions that OPEN something are pressed on his behalf; a card whose first button copies,
   * decides or sends is shown and left for him to tap. If the card is gone (handled already, or it
   * is the other owner's), he is told so and taken where the feed would have gone. */
  var FOCUS_OPENS = { 'go-routes': 1, 'fix-truck': 1, 'order-edit': 1, 'more-open': 1, 'outreach-open': 1,
    'go-money': 1, 'cycle-phones': 1, 'recovery-open': 1, 'day-review': 1, 'distance-open': 1, 'thank-open': 1,
    'go-reorders': 1, 'fee-text-open': 1, 'fee-orders': 1, 'day-packet': 1 };
  function focusAskedCard() {
    var f = state.focusCard;
    if (!f || state.screen !== 'today') return;
    state.focusCard = null;
    var node = null;
    Array.prototype.some.call(document.querySelectorAll('#main [data-card]'), function (n) {
      if ((' ' + n.getAttribute('data-card') + ' ').indexOf(' ' + f.key + ' ') !== -1) { node = n; return true; }
      return false;
    });
    if (!node && f.highlightOnly) {
      /* An alert whose card is gone (handled, or not this person's): the alert's own plain line says so
         (runAlertAfterRender); never a toast that sounds like an error. */
      window.__hsfLastFocus = { key: f.key, found: false, act: null, opened: false };
      return;
    }
    if (!node) {
      window.__hsfLastFocus = { key: f.key, found: false, act: null, opened: false };
      toast('That alert is not on your TODAY now \u2014 it may already be handled.');
      var o = String(f.open || '');
      if (/^day:\d{4}-\d{2}-\d{2}$/.test(o)) { adoptRouteDate(o.slice(4)); state.screen = 'routes'; render(); }
      else if (o === 'money' || o === 'orders' || o === 'activity') { state.screen = o; render(); }
      else if (o === 'reorders') { openMessages('REORDER'); }
      return;
    }
    for (var p = node.parentNode; p && p !== document.body; p = p.parentNode) {
      if (p.tagName === 'DETAILS' && !p.open) p.open = true;
    }
    /* A card that is not the lead is on the "N more things" page: open that page, then land on the card. */
    if (node.closest('.today-off')) setTodayPage(state.todayPage === 'more' ? 'lead' : 'more');
    node.classList.add('exc--focus');
    node.setAttribute('data-focused', '1');
    try { node.scrollIntoView({ block: 'center' }); } catch (e) { /* cosmetic */ }
    var main = node.querySelector('[data-main="1"]') || node.querySelector('.rowcard-actions button[data-act]');
    var act = main ? main.getAttribute('data-act') : '';
    window.__hsfLastFocus = { key: f.key, found: true, act: act || null, opened: !!(main && FOCUS_OPENS[act]) };
    if (main && FOCUS_OPENS[act] && !main.disabled && !f.highlightOnly) main.click();
  }
  window.__hsfFocusCard = function (key, open) { state.focusCard = { key: key, open: open || '' }; focusAskedCard(); };

  /* THE ONE THING A CARD SAYS ABOUT TIMING (5.0H.59, Phase 1).

     The server resolves this — functions/_lib/order-chronology.mjs — and sends
     `timing_state` and `timing_says`. This mirrors the rule only as a fallback
     for a row that arrived from an older cached response, so a screen mid-
     upgrade degrades to the same single answer rather than to the old
     contradiction.

     THE INVARIANT: exactly one of PROMISED / PREFERRED / FLEXIBLE, and the
     words "nothing promised" can never appear beside the word PROMISED. */
  function timingSays(o) {
    if (o && o.timing_says) return o.timing_says;
    var commitment = String((o && o.time_commitment) || '').trim();
    if (commitment) return 'PROMISED ' + commitment;
    var window = String((o && o.time_window) || '').trim();
    if (window) {
      /* A bare word is a preference; anything with a clock in it is a promise
         the planner would honour, and calling that "nothing promised" is the
         lie this function exists to stop. */
      return /\d/.test(window)
        ? 'PROMISED ' + window
        : 'PREFERRED ' + window.toUpperCase() + ' \u00b7 NOT PROMISED';
    }
    return 'FLEXIBLE \u00b7 NOTHING PROMISED';
  }

  function timingStateOf(o) {
    if (o && o.timing_state) return o.timing_state;
    var says = timingSays(o);
    return says.indexOf('PROMISED ') === 0 ? 'PROMISE'
      : says.indexOf('PREFERRED') === 0 ? 'PREFERENCE' : 'NONE';
  }

  function timingPillHtml(o) {
    var state = timingStateOf(o);
    var cls = state === 'PROMISE' ? 'pill pill--warn'
      : state === 'PREFERENCE' ? 'pill' : 'pill pill--quiet';
    return '<p class="rowcard-meta"><span class="' + cls + '">' +
      esc(timingSays(o)) + '</span></p>';
  }

  /* ACTIVE IS THE SERVER'S ANSWER (owner 2026-10-06): not delivered or completed, not cancelled or
     void, not archived, not a pre-cutover import (orders.js, ACTIVE_SQL). The status-word rule below is
     only for an order object that did not come from the list (an older cached response). */
  function orderIsActive(o) {
    if (o && typeof o.is_active === 'boolean') return o.is_active;
    var st = String(o.order_status || '').toUpperCase();
    if (st === 'COMPLETED' || st === 'CANCELED' || st === 'CANCELLED' || st === 'VOID') return false;
    if (o.archived_at || Number(o.pre_cutover || 0)) return false;
    return true;
  }

  function renderOrders() {
    var tab = state.orderTab || 'ACTIVE';
    el('main').innerHTML =
      /* THE REAL ORDERS FIRST (orders-hotfix-1; owner 2026-10-06: "I want the real orders to be shown
         first"). The controls and the list are one card, so at 320 x 568 the first order is on the
         first screen under the controls, and nothing else sits between them. */
      '<section class="card orders-top">' +
        /* THE RAREST ACTION WAS THE LOUDEST THING ON THE SCREEN (5.0H.71).
           HSF's orders arrive by themselves — all 263 in production came
           through intake, and every order on the next real Saturday is a
           website order. Manual entry is for the phone call and the text
           message, and it was a full-width brand-red block above everything,
           on a screen whose actual job is finding and reading orders.
           It is one tap away and no longer the first thing the eye lands on. */
        '<div class="row">' +
          /* The box says what it searches in its placeholder; its name is read aloud (aria-label)
             without a separate visible "SEARCH" line above it (orders-hotfix-1: the real orders first). */
          '<label class="field" style="flex:1 1 auto">' +
            '<input id="orderSearch" aria-label="Search orders by name, address or phone" placeholder="Name, address or phone" value="' + esc(state.orderQuery || '') + '"></label>' +
        '</div>' +
        /* A FILTER IS NOT AN ACTION (5.0H.70).

           These were `btn--primary` when selected — the same full-width brand
           red as + NEW ORDER, directly beneath it. Two identical red blocks,
           one of which does something and one of which describes what you are
           looking at. And because `.rowcard-actions` lets buttons grow, the
           three of them wrapped onto three separate rows at every width, so a
           screen whose job is reading orders opened with four rows of chrome.

           One row now, three equal parts, and the selected one reads as
           SELECTED rather than as the thing to press. */
        '<div class="segmented" role="group" aria-label="Which orders">' +
          ['ACTIVE', 'COMPLETED', 'ALL'].map(function (t) {
            return '<button type="button" class="segmented__opt' +
              (tab === t ? ' segmented__opt--on' : '') + '" data-act="order-tab" ' +
              'aria-pressed="' + (tab === t ? 'true' : 'false') +
              '" data-id="' + t + '">' + t + '</button>';
          }).join('') +
        '</div>' +
        '<div class="feechips" id="feeChips" role="group" aria-label="Long-distance fee texts">' + feeChipsHtml() + '</div>' +
        /* The rare action shares the list's title row (delivery-fee-economics-1): the two fee chips above
           took a row of ORDERS, and the first real order must still be on the first screen at 320 x 568. */
        '<div class="orders-titlebar">' +
          '<h2 id="orderListTitle" class="orders-title">Orders</h2>' +
          '<button type="button" class="btn btn--quiet btn--sm addbyhand" data-act="new-order" aria-label="Add an order by hand">' +
            '+ Add by hand</button>' +
        '</div>' +
        '<div id="orderList"><p class="empty">Loading…</p></div>' +
      '</section>';
      /* ACTIVE ORDERS ONLY (owner bug 2026-10-06; customer-messaging-2 on 5.0H.106.1). The reorder
         opportunities that sat here, above the order list, live in the shared customer-message queue
         (TODAY's REORDER card, the evening reminder, #reorders and More all open it). Nothing
         reorder-related is on this screen: 5.0H.106.1's interim line at the bottom of ORDERS and its
         own #reorders screen are superseded by Customer messages; the real orders stay first. */

    var search = el('orderSearch');
    search.addEventListener('input', function () {
      state.orderQuery = search.value;
      paintOrders();
    });

    loadOrders();
    loadFeeChips();
  }

  /* REORDER OPPORTUNITIES — THE OWNER'S APPROVAL QUEUE (Repeat Revenue 2).
     One row per past paid customer: the greeting every text uses (a recorded title + last name; with none, "Mr."/"Ms." + last name for an obviously gendered first name, otherwise the first name), the
     last purchase month and package, the suggested package (same as last), why they are eligible
     in words, and the drafted text. The owner taps APPROVE, SKIP or HOLD. Only an approved row
     shows COPY TEXT and I SENT IT: HSF sends nothing, Bray sends from his own phone. After the ask
     there is at most ONE follow-up, 10 to 14 days later, only with no reply and no order. */
  function reorderRowHtml(o, mode) {
    var who = o.customer
      ? '<strong>' + esc(o.customer) + '</strong>'
      : '<strong><span class="pill pill--warn">' + esc(o.blocker || 'CUSTOMER LAST NAME NEEDED') + '</span></strong>';
    var head = '<div class="rowcard-top">' + who + '<span>' + esc(o.phone || '') + '</span></div>';
    if (mode === 'held') {
      return '<div class="rowcard" data-rr-held="' + esc(o.id) + '">' + head +
        '<p class="rowcard-meta">Last purchase: ' + esc(o.last_purchase_month || '') + ' · ' + esc(o.package || '') + '</p>' +
        '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--sm" data-act="rr-release" data-id="' + esc(o.id) + '">RELEASE</button>' +
          '<button type="button" class="btn btn--sm btn--quiet" data-act="rr-skip" data-id="' + esc(o.id) + '">SKIP</button>' +
        '</div></div>';
    }
    if (mode === 'follow') {
      return '<div class="rowcard" data-rr-follow="' + esc(o.id) + '">' + head +
        '<p class="rowcard-meta">Asked ' + esc(bizDayOf(o.sent_at)) + ', no reply and no order yet. ' +
          'One follow-up is allowed, until ' + esc(o.closes_on || '') + '. Then no more texts this season.</p>' +
        (o.draft
          ? '<p class="rr-draft" id="rrText_' + esc(o.id) + '" style="margin:8px 0;padding:10px;border-radius:8px;background:var(--paper-2,#f4f1ec);white-space:pre-wrap">' +
              esc(o.draft) + '</p>' +
            '<div class="rowcard-actions">' +
              '<button type="button" class="btn btn--sm btn--primary" data-act="rr-copy" data-id="' + esc(o.id) + '">COPY TEXT</button>' +
              '<button type="button" class="btn btn--sm" data-act="rr-follow-sent" data-id="' + esc(o.id) + '">I SENT THE FOLLOW-UP</button>' +
            '</div>'
          : '') +
        '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--sm btn--quiet" data-act="rr-reply" data-id="' + esc(o.id) + '">THEY REPLIED</button>' +
          '<button type="button" class="btn btn--sm btn--quiet" data-act="rr-stop" data-id="' + esc(o.id) + '">STOP TEXTING</button>' +
        '</div></div>';
    }
    var approved = o.state === 'APPROVED';
    return '<div class="rowcard" data-rr="' + esc(o.id) + '" data-rrstate="' + esc(o.state) + '">' + head +
      '<p class="rowcard-meta">Last purchase: ' + esc(o.last_purchase_month || '') + ' · ' + esc(o.package || '') + '</p>' +
      '<p class="rowcard-meta">Suggest: ' + esc(o.suggested_package_words || '') + '</p>' +
      '<p class="rowcard-meta rr-reason">Why: ' + esc(o.reason || '') + '</p>' +
      (o.draft
        ? '<p class="rr-draft" id="rrText_' + esc(o.id) + '" style="margin:8px 0;padding:10px;border-radius:8px;background:var(--paper-2,#f4f1ec);white-space:pre-wrap">' +
            esc(o.draft) + '</p>'
        : '<p class="rowcard-meta">Add their name on the order to get a text.</p>') +
      (approved
        ? '<p class="rowcard-meta"><span class="pill pill--ok">APPROVED</span> Copy it, send it from your phone, then tap I SENT IT.</p>' +
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--sm btn--primary" data-act="rr-copy" data-id="' + esc(o.id) + '">COPY TEXT</button>' +
            '<button type="button" class="btn btn--sm" data-act="rr-sent" data-id="' + esc(o.id) + '">I SENT IT</button>' +
          '</div>' +
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--sm btn--quiet" data-act="rr-skip" data-id="' + esc(o.id) + '">SKIP</button>' +
            '<button type="button" class="btn btn--sm btn--quiet" data-act="rr-stop" data-id="' + esc(o.id) + '">STOP TEXTING</button>' +
          '</div>'
        : '<div class="rowcard-actions">' +
            /* ONE TAP (owner 10/8): COPY TEXT copies the whole message, website line included, and approves
               it in the same tap. APPROVE stays as a quiet control for the review-first path. */
            (o.draft ? '<button type="button" class="btn btn--sm btn--primary" data-act="rr-copy-approve" data-id="' + esc(o.id) + '">COPY TEXT</button>' : '') +
            (o.draft ? '<button type="button" class="btn btn--sm btn--quiet" data-act="rr-approve" data-id="' + esc(o.id) + '">APPROVE</button>' : '') +
            '<button type="button" class="btn btn--sm" data-act="rr-skip" data-id="' + esc(o.id) + '">SKIP</button>' +
            '<button type="button" class="btn btn--sm" data-act="rr-hold" data-id="' + esc(o.id) + '">HOLD</button>' +
          '</div>') +
      '</div>';
  }

  function reorderAction(id, body, done) {
    if (state.online === false) { toast('OFFLINE \u2014 nothing was saved.'); return; }
    body.id = id;
    return api('/operator/repeat-revenue', { method: 'POST', body: body })
      .then(function (r) { toast(done || r.note || 'Saved'); if (state.screen === 'messages') loadMessages(); })
      .catch(function (err) { toast(err.message); });
  }

  function openReorderReplySheet(id) {
    openSheet({
      title: 'What did they say?',
      subtitle: 'Paste or type their reply. A request to stop is recorded and honored for good.',
      okLabel: 'SAVE',
      focus: '#rr_text',
      body:
        fieldHtml('rr_text', 'Their reply', '', { textarea: true, rows: 3 }) +
        selectHtml('rr_answer', 'In short', 'OTHER', [
          { value: 'YES_ORDER', label: 'Yes, they want wood' },
          { value: 'NOT_NOW', label: 'Not this season' },
          { value: 'OTHER', label: 'Something else' }
        ]),
      onSave: function () {
        return api('/operator/repeat-revenue', { method: 'POST', body: {
          id: id, action: 'REPLY', text: val('rr_text'), answer: val('rr_answer') } })
          .then(function (r) {
            toast(r.opted_out ? 'Recorded: they will not be texted again' : 'Reply saved');
            if (state.screen === 'messages') loadMessages();
          });
      }
    });
  }

  function loadOrders() {
    return api('/operator/orders').then(function (data) {
      state.orders = data.orders || [];
      state.ordersActiveCount = typeof data.active_count === 'number' ? data.active_count : null;
      /* WHAT HSF STILL OWES IN WOOD, ON THE ORDERS SCREEN (5.0H.73).
         "Manual order for [a customer] still NOT showing" — because a make-good was
         recorded as a service recovery and rendered nowhere the owner looks. */
      state.recoveries = data.service_recovery || [];
      paintOrders();
    }).catch(function (err) {
      var box = el('orderList');
      if (box) box.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
    });
  }

  function paintOrders() {
    var box = el('orderList');
    if (!box) return;
    var tab = state.orderTab || 'ACTIVE';
    var q = String(state.orderQuery || '').toLowerCase().trim();

    /* A FEE CHIP IS OPEN: its rows replace the list. Tapping a row opens the TODAY card's sheet. */
    if (state.orderFeeView) {
      var ftitle = el('orderListTitle');
      if (ftitle) ftitle.textContent = state.orderFeeView === 'TEXT' ? 'Fee texts to send' : 'Waiting for an answer';
      box.innerHTML = feeRowsHtml(state.orderFeeView);
      return;
    }

    var rows = (state.orders || []).filter(function (o) {
      if (tab === 'ACTIVE' && !orderIsActive(o)) return false;
      if (tab === 'COMPLETED' && orderIsActive(o)) return false;
      if (!q) return true;
      return [o.customer_name, o.address, o.phone].join(' ').toLowerCase().indexOf(q) !== -1;
    });

    /* THE SERVER ALREADY SENT ACTIVE WORK IN DELIVERY ORDER — earliest day at
       the top, promised times in the order they fall due. History is the one
       list that reads backwards from now. */
    if (tab === 'COMPLETED') {
      rows = rows.slice().sort(function (a, b) {
        var ca = String(a.created_at || ''), cb = String(b.created_at || '');
        if (ca !== cb) return ca > cb ? -1 : 1;
        return String(a.id || '') < String(b.id || '') ? -1 : 1;
      });
    }

    var title = el('orderListTitle');
    /* The count is the server's count of active orders, so the tab says how many there are even when
       a search narrows the list; with a search it says how many match. "Active orders · N" counts
       ORDERS (customer-messaging-2 supersedes 5.0H.106.1's orders + make-up cards): a make-up delivery
       still owed rides at the top of the list and is visibly not an order. */
    var activeN = q ? rows.length : (typeof state.ordersActiveCount === 'number' ? state.ordersActiveCount : rows.length);
    if (title) title.textContent = tab === 'ACTIVE' ? 'Active orders \u00b7 ' + activeN
      : (tab === 'COMPLETED' ? 'Completed' : 'All orders');
    if (title) title.setAttribute('data-count', tab === 'ACTIVE' ? String(activeN) : '');

    /* MAKE-UP DELIVERIES ARE ACTIVE WORK (5.0H.73).

       They ride at the top of the active list because they are the oldest
       promise HSF is carrying, and because the owner could not find one at all
       when it lived only in a table. They are visibly not orders — no price
       where a price would be, and the reason in place of a package — so nobody
       mistakes a make-good for a sale. */
    /* Only promises with nothing scheduled against them. The server decides
       which those are — see the projection in orders.js. */
    var recs = (tab === 'ACTIVE') ? (state.recoveries || []) : [];
    if (q) {
      recs = recs.filter(function (r) {
        return (String(r.customer_name || '') + ' ' + String(r.what || '') + ' ' +
                String(r.reason || '')).toLowerCase().indexOf(q) !== -1;
      });
    }

    box.innerHTML = (recs.length || rows.length)
      ? recs.map(recoveryRowCard).join('') + rows.map(orderRowCard).join('')
      : '<p class="empty">' + (tab === 'ACTIVE'
          /* "That is a good thing" is a claim about the world, and it is
             false when intake is stalled — the orders exist, in Google Sheets,
             and HSF simply cannot see them. State the fact only. */
          ? 'No active orders in HSF.'
          : 'Nothing here yet.') + '</p>';
  }

  function recoveryRowCard(r) {
    return '<div class="rowcard rowcard--recovery" data-act="recovery-open" ' +
        'data-id="' + esc(r.service_recovery_id) + '">' +
      '<div class="rowcard-top"><strong>' +
        esc(r.customer_name || 'Customer not linked yet') + '</strong>' +
        '<span>' + (r.pricing_treatment === 'COMPLIMENTARY' ? 'No charge'
          : (r.charge_display ? '$' + esc(r.charge_display) : 'Price not set')) +
      '</span></div>' +
      '<p class="rowcard-meta"><strong>MAKE-UP DELIVERY</strong> · ' + esc(r.what) + '</p>' +
      '<p class="sub">' + esc(r.reason) + '</p>' +
      (r.blocked_reason
        ? '<p class="sub"><strong>' + esc(r.blocked_reason) + '</strong> — it cannot go ' +
          'on a Saturday until somebody says what it takes up in a truck.</p>'
        : '') +
      (r.needs_customer
        ? '<p class="sub"><strong>Not linked to a customer yet.</strong></p>' : '') +
    '</div>';
  }

  function orderRowCard(o) {
    var when = o.planned_date || o.requested_date || '';
    var money = o.amount_due_display ? '$' + o.amount_due_display : '';
    /* A MAKE-GOOD SAYS SO ON THE DELIVERY (5.0H.76). Since the promise is no
       longer a second card, this is the only place it can say it — and a free
       delivery with nothing marking it reads as a pricing bug. */
    return '<div class="rowcard' + (o.is_service_recovery_fulfilment ? ' rowcard--recovery' : '') + '"' +
        (o.is_service_recovery_fulfilment
          ? ' data-act="recovery-open" data-id="' + esc(o.service_recovery_id) + '"' : '') + '>' +
      '<div class="rowcard-top"><strong>' + esc(o.customer_name || 'Unnamed') + '</strong>' +
        '<span>' + (o.no_package ? '<span class="pill pill--bad" data-no-package>NO PACKAGE CHOSEN</span> ' : '') +
        (o.is_service_recovery_fulfilment
          ? (o.recovery_pricing_treatment === 'COMPLIMENTARY' ? 'No charge' : esc(money))
          : esc(money)) + '</span></div>' +
      (referrals[o.id] ? '<p class="rowcard-meta">' + refBadge(o.id) + '</p>' : '') +
      (o.is_service_recovery_fulfilment
        ? '<p class="rowcard-meta"><strong>MAKE-GOOD</strong> · ' +
            esc(o.recovery_what || '') + '</p>'
        : '') +
      '<p class="rowcard-meta">' +
        /* WORDS A PERSON USES (5.0H.49C). "JUNIOR · STACKED · for 2181-06-09 ·
           NEW" was three enums and an ISO date on a customer's row. */
        [o.items_summary || humanPackage(o.package) || (o.no_package ? 'no package' : ''), o.service ? String(o.service).toLowerCase() : '',
         when ? shortDay(when) : '',
         o.order_status && o.order_status !== 'NEW' ? String(o.order_status).toLowerCase() : '']
          .filter(Boolean).map(esc).join(' · ') +
      '</p>' +
      /* WHEN THE CUSTOMER WANTS IT, ON THE SCREEN WHERE ORDERS LIVE
         (5.0H.23, Part 9).

         `orderCard()` has always shown this. That renderer is only used by the
         ROUTES unassigned list — the ORDERS tab, which is where a person
         actually goes looking at an order, used this one and showed no timing
         at all. So a customer who asked for the afternoon, or who was PROMISED
         a window, looked identical to one who did not care, on the screen where
         Harlan decides what to do about them.

         Same distinction as everywhere else: a preference is what they would
         like, a promise is something HSF agreed to and cannot miss. */
      /* ONE TIMING STATE, NEVER TWO (5.0H.59, Phase 1).

         This was two consecutive `if` blocks, not an if/else, and it was
         defensible when `time_window` held MORNING and `time_commitment` held
         a real interval — two different kinds of fact. 5.0H.57A then made the
         form write the SAME clock sentence into both fields, deliberately, so
         the card and the planner could not disagree. Nobody revisited the
         renderer, and from that day every windowed order rendered one line
         saying "5:00am-10:00am preferred — nice to hit, nothing promised"
         beside "PROMISED 5:00am-10:00am".

         The state is resolved on the server now — see
         functions/_lib/order-chronology.mjs — so it is mutually exclusive by
         construction rather than by everyone remembering to write `else`. */
      timingPillHtml(o) +
      (o.address ? '<p class="rowcard-meta">' + esc(o.address) + '</p>' : '') +
      '<div class="rowcard-actions">' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="order-edit" data-id="' + esc(o.id) + '">' +
          (orderIsActive(o) ? 'OPEN' : 'VIEW / CORRECT') + '</button>' +
      '</div>' +
      ackBlock(o) +
      '</div>';
  }

  /* ---------- the order sheet ----------

     One screen with everything about a job, priced live as you change it. The
     price line updates from the server's own pricing on every relevant change,
     so what the operator sees before saving is exactly what a route would be
     approved at. */

  var PKGS = ['', 'FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM'];
  var SERVICES = ['', 'STACKED', 'DUMPED'];

  /* ---------- PACKAGE LINES: "ADD ANOTHER PACKAGE" ----------

     The database has carried real package LINES since 0018 and the pricer has
     been additive since 5.0H.8, but until now the only way to put two packages
     on one order was an API call. On the phone the order sheet still offered
     one dropdown, so a customer who wanted a Sophomore and a Junior became a
     judgement call — pick one and write the rest in the notes, or open two
     orders for one delivery. Both are wrong, and both were happening.

     This is that workflow. It edits an array, never a single field, and every
     number it shows comes back from the server's own pricer (POST
     /operator/price with items[]), because the service adjustment applies ONCE
     to the additive base — a browser adding up per-package prices would quote
     a different figure from the one an approval stamps. */

  /* PRICING CODES ARE HSF'S, NOT LYLE'S (custom-order hotfix, 2026-09-16). The order sheet
     printed CUSTOM_FORMULA under a $0.00 that was never going to be the price. Said in words,
     and anything unrecognised says nothing rather than a code. */
  var PRICE_BASIS_WORDS = {
    STANDARD: 'Standard package price',
    ADDITIVE_ITEMS: 'Packages added together',
    CUSTOM_FORMULA: 'Custom price, worked out from the piece count',
    ORDER_TOTAL_OVERRIDE: 'Price set by hand',
    'EXPLICIT OVERRIDE': 'Price set by hand'
  };
  function priceBasisWords(code) { return PRICE_BASIS_WORDS[String(code || '')] || ''; }

  /* An order with a CUSTOM line and no piece count has no price yet, whatever $0 says. */
  function customLineUncounted(items) {
    return (items || []).some(function (i) {
      return String(i.package || '').toUpperCase() === 'CUSTOM' &&
        !(Number(i.custom_pieces) > 0);
    });
  }

  function LineEditor(root, initialItems, opts) {
    opts = opts || {};
    var self = {};
    var lines = (initialItems && initialItems.length)
      ? initialItems.map(function (i) {
        return { package: i.package || '', quantity: Number(i.quantity) || 1,
                 custom_pieces: i.custom_pieces === null || i.custom_pieces === undefined
                   ? '' : String(i.custom_pieces) };
      })
      /* One line to start with — an order sheet that opens empty makes the
         common single-package case feel like extra work. */
      : [{ package: '', quantity: 1, custom_pieces: '' }];
    var errors = {};
    var priceTimer = null;
    /* FILL MY SPACE (0082): an explicit choice on the order's CUSTOM line, never inferred from a
       blank count. Kept when the planning estimate is typed, changed or cleared. */
    var fillSpace = String(opts.fillMode || '').toUpperCase() === 'FILL_SPACE';
    function hasCustomLine() {
      return lines.some(function (l) { return l.package === 'CUSTOM'; });
    }
    self.fillMode = function () { return fillSpace && hasCustomLine() ? 'FILL_SPACE' : null; };

    self.items = function () {
      return lines.filter(function (l) { return l.package; }).map(function (l) {
        var it = { package: l.package, quantity: Number(l.quantity) || 1 };
        if (l.package === 'CUSTOM') it.custom_pieces = l.custom_pieces === '' ? null : Number(l.custom_pieces);
        return it;
      });
    };
    self.isEmpty = function () { return self.items().length === 0; };

    /* Said next to the line it is about, not collected at the bottom where the
       Operator has to work out which of four lines is wrong. */
    self.validate = function () {
      errors = {};
      lines.forEach(function (l, i) {
        if (!l.package) { if (lines.length > 1 || opts.requirePackage) errors[i] = 'Choose a package for this line.'; return; }
        var q = Number(l.quantity);
        if (!isFinite(q) || q < 1 || Math.round(q) !== q) { errors[i] = 'How many? Use a whole number, 1 or more.'; return; }
        if (q > 20) { errors[i] = 'That is more than 20 of one package — check it before saving.'; return; }
        /* FILL MY SPACE SAVES (sat-casey, 2026-09-29). A blank count is FILL MY SPACE /
           QUANTITY TBD, and the order still saves: this used to refuse it, so a real
           fill-my-space order could not even have its date moved. The planning estimate is
           asked for by TODAY (PLANNING QUANTITY NEEDED), never by SAVE. A count that is typed
           must still be a real one. */
        if (l.package === 'CUSTOM' && String(l.custom_pieces).trim() !== '') {
          var p = Number(l.custom_pieces);
          if (!isFinite(p) || p < 1 || Math.round(p) !== p) {
            errors[i] = 'Pieces must be a whole number, 1 or more — or leave it blank for fill my space.';
          }
        }
      });
      return Object.keys(errors).length === 0;
    };

    function lineHtml(l, i) {
      var isCustom = l.package === 'CUSTOM';
      var firstCustom = isCustom && lines.findIndex(function (x) { return x.package === 'CUSTOM'; }) === i;
      var fillHere = isCustom && fillSpace;
      return '<div class="pkgline" data-line="' + i + '">' +
        '<div class="pkgline-top">' +
          '<label class="field pkgline-pkg"><span>Package</span>' +
            '<select data-line-field="package" data-line="' + i + '">' +
              PKGS.map(function (p) {
                return '<option value="' + esc(p) + '"' + (l.package === p ? ' selected' : '') + '>' +
                  esc(p || 'Choose…') + '</option>';
              }).join('') +
            '</select></label>' +
          '<label class="field pkgline-qty"><span>How many</span>' +
            '<input type="number" inputmode="numeric" min="1" step="1" ' +
              'data-line-field="quantity" data-line="' + i + '" value="' + esc(l.quantity) + '"></label>' +
          '<button type="button" class="btn btn--quiet pkgline-x" data-line-remove="' + i + '" ' +
            'aria-label="Remove this package line">REMOVE</button>' +
        '</div>' +
        (firstCustom
          ? '<label class="pkgline-fill"><input type="checkbox" data-fill-space' + (fillSpace ? ' checked' : '') + '> ' +
              '<strong>FILL MY SPACE</strong> (the count is a planning estimate)</label>'
          : '') +
        (isCustom
          ? '<label class="field"><span>' + (fillHere
                ? 'Planning estimate ~ pieces (truck capacity only)' : 'How many pieces?') + '</span>' +
            '<input type="number" inputmode="numeric" min="1" step="1" ' +
              'data-line-field="custom_pieces" data-line="' + i + '" value="' + esc(l.custom_pieces) + '"></label>' +
            (fillHere
              ? '<p class="sub pkgline-tbd"><strong>FILL MY SPACE, quantity TBD</strong> until the driver records the ' +
                  '<strong>actual count</strong> at SPACE FULL. That count is the quantity and sets the final price. ' +
                  'The number here is only the planning estimate for the truck \u2014 never the quantity or a quote.</p>'
              : '<p class="sub pkgline-tbd">Blank = <strong>FILL MY SPACE, quantity TBD</strong>. ' +
              'The driver counts it at CUSTOMER SAID STOP. A number here is the estimate HSF ' +
              'plans the load with until then.</p>')
          : '') +
        '<div class="pkgline-sub" data-line-sub="' + i + '"></div>' +
        (errors[i] ? '<p class="pkgline-err" role="alert">' + esc(errors[i]) + '</p>' : '') +
      '</div>';
    }

    self.render = function () {
      root.innerHTML =
        '<div class="pkglines-head"><span>PACKAGES ON THIS ORDER</span></div>' +
        lines.map(lineHtml).join('') +
        '<button type="button" class="btn btn--dark pkgline-add" data-line-add>+ ADD ANOTHER PACKAGE</button>' +
        '<div class="pkgtotals" data-totals><p class="sub">Add a package to see the price.</p></div>';
      self.reprice();
    };

    /* The totals are the server's, always. On a failure the last good numbers
       stay on screen with a plain warning rather than a guess. */
    self.reprice = function () {
      if (priceTimer) clearTimeout(priceTimer);
      priceTimer = setTimeout(function () {
        var items = self.items();
        var box = root.querySelector('[data-totals]');
        if (!items.length) {
          if (box) box.innerHTML = '<p class="sub">Add a package to see the price.</p>';
          return;
        }
        api('/operator/price', { method: 'POST', body: {
          items: items, service: opts.service ? opts.service() : null,
          amount_override_cents: opts.override ? opts.override() : null
        } }).then(function (r) {
          (r.lines || []).forEach(function (l, i) {
            /* Map priced lines back onto the editable rows, skipping rows with
               no package chosen — those are not priced and must not shift the
               subtotals onto the wrong row. */
            var idx = -1, seen = 0;
            for (var k = 0; k < lines.length; k++) {
              if (!lines[k].package) continue;
              if (seen === i) { idx = k; break; }
              seen++;
            }
            var sub = idx === -1 ? null : root.querySelector('[data-line-sub="' + idx + '"]');
            if (sub) {
              sub.textContent = (l.package === 'CUSTOM' && !(Number(l.custom_pieces) > 0))
                ? l.quantity + ' × CUSTOM — fill my space, quantity TBD'
                : l.quantity + ' × ' + l.package +
                  (l.each_display ? ' at $' + l.each_display + ' each' : '') +
                  (l.line_display ? ' = $' + l.line_display : '');
            }
          });
          if (!box) return;
          /* QUANTITY TBD IS NOT $0 (sat-casey). An uncounted fill-my-space line adds nothing
             to the pricer's total, so "Customer pays $0.00" would be a fake price. Without an
             agreed amount the sheet says TBD and leaves the header saying it is not priced. */
          var overrideOn = opts.override && opts.override() !== null && opts.override() !== '';
          if (r.quantity_tbd && !overrideOn) {
            box.innerHTML =
              (Number(r.additive_base_cents) > 0
                ? '<div class="pkgtotal-row"><span>Counted packages</span><strong>$' +
                    esc(dollars(r.additive_base_cents)) + '</strong></div>'
                : '') +
              '<div class="pkgtotal-row pkgtotal-row--due"><span>Customer pays</span><strong>TBD</strong></div>' +
              '<p class="sub">FILL MY SPACE — the price comes from the driver\u2019s count at ' +
                'CUSTOMER SAID STOP' + (Number(r.additive_base_cents) > 0 ? ', plus the packages above' : '') +
                '. Planning needs an estimated piece count before Saturday can be sent.</p>';
            var tNow = document.getElementById('priceNow');
            var tWhy = document.getElementById('priceBasis');
            if (tNow) tNow.textContent = 'Not priced yet';
            if (tWhy) tWhy.textContent = 'Fill my space — quantity TBD until the driver counts it.';
            var tBox = document.getElementById('priceBox');
            if (tBox) tBox.classList.add('pricebox--unpriced');
            return;
          }
          /* FILL MY SPACE (0082): with a planning estimate the pricer returns a figure, and it is
             an ESTIMATE. The customer pays what the driver's actual count makes it. */
          if (self.fillMode() && !overrideOn) {
            box.innerHTML =
              '<div class="pkgtotal-row" data-fill-estimate-price><span>Planning estimate price (not a quote)</span><strong>~$' +
                esc(r.amount_due_display || dollars(r.amount_due_cents)) + '</strong></div>' +
              '<div class="pkgtotal-row pkgtotal-row--due" data-fill-final-price><span>Final price</span><strong>' +
                (opts.finalDisplay ? '$' + esc(opts.finalDisplay) : 'TBD') + '</strong></div>' +
              '<p class="sub">FILL MY SPACE \u2014 the final price comes from the driver\u2019s actual count at SPACE FULL.</p>';
            var fNow = document.getElementById('priceNow');
            var fWhy = document.getElementById('priceBasis');
            if (fNow) fNow.textContent = opts.finalDisplay ? '$' + opts.finalDisplay : 'Final price TBD';
            if (fWhy) fWhy.textContent = opts.finalDisplay ? 'Final price, from the driver\u2019s actual count.'
              : 'Fill my space \u2014 set by the driver\u2019s actual count.';
            var fBox = document.getElementById('priceBox');
            if (fBox) fBox.classList.toggle('pricebox--unpriced', !opts.finalDisplay);
            return;
          }
          box.innerHTML =
            '<div class="pkgtotal-row"><span>Packages</span><strong>$' +
              esc(dollars(r.additive_base_cents)) + '</strong></div>' +
            (r.dump_discount_applied
              ? '<div class="pkgtotal-row pkgtotal-row--adj"><span>Dumped instead of stacked</span>' +
                '<strong>−$' + esc(dollars(r.dump_discount_cents)) + '</strong></div>'
              : '') +
            (r.basis === 'EXPLICIT OVERRIDE'
              ? '<div class="pkgtotal-row pkgtotal-row--adj"><span>Overridden</span><strong>manual</strong></div>'
              : '') +
            '<div class="pkgtotal-row pkgtotal-row--due"><span>Customer pays</span><strong>$' +
              esc(r.amount_due_display || '—') + '</strong></div>' +
            '<p class="sub">' + esc(r.summary || '') + ' · ' +
              esc(String(r.junior_equivalents)) + ' junior-equivalents of load' +
              (priceBasisWords(r.basis) ? ' · ' + esc(priceBasisWords(r.basis)) : '') + '</p>';
          /* The header above the form follows the live price, so it never shows a stale $0
             beside the real figure. */
          var now = document.getElementById('priceNow');
          var why = document.getElementById('priceBasis');
          if (now) now.textContent = '$' + (r.amount_due_display || '—');
          if (why) why.textContent = priceBasisWords(r.basis);
          var pbox = document.getElementById('priceBox');
          if (pbox) pbox.classList.remove('pricebox--unpriced');
        }).catch(function () {
          if (box) box.insertAdjacentHTML('beforeend',
            '<p class="sub">Could not reach the price service — the numbers above may be stale.</p>');
        });
      }, 180);
    };

    function dollars(cents) {
      if (cents === null || cents === undefined) return '—';
      return (cents / 100).toFixed(2);
    }

    root.addEventListener('input', onEdit);
    root.addEventListener('change', onEdit);
    function onEdit(e) {
      if (e.target.hasAttribute && e.target.hasAttribute('data-fill-space')) {
        if (e.type !== 'change') return;
        fillSpace = !!e.target.checked;
        self.render();
        return;
      }
      var f = e.target.getAttribute && e.target.getAttribute('data-line-field');
      if (!f) return;
      var i = Number(e.target.getAttribute('data-line'));
      var wasCustom = lines[i].package === 'CUSTOM';
      lines[i][f] = e.target.value;
      /* Switching to or from CUSTOM changes which inputs exist, so that one
         redraws; everything else keeps focus where the Operator left it. */
      if (f === 'package' && (wasCustom || e.target.value === 'CUSTOM')) { self.render(); return; }
      self.reprice();
    }

    root.addEventListener('click', function (e) {
      var add = e.target.closest && e.target.closest('[data-line-add]');
      if (add) {
        lines.push({ package: '', quantity: 1, custom_pieces: '' });
        self.render();
        var sels = root.querySelectorAll('[data-line-field="package"]');
        if (sels.length) sels[sels.length - 1].focus();
        return;
      }
      var rm = e.target.closest && e.target.closest('[data-line-remove]');
      if (!rm) return;
      var i = Number(rm.getAttribute('data-line-remove'));
      var l = lines[i];
      var hasData = !!(l && (l.package || String(l.custom_pieces || '').trim() ||
                             Number(l.quantity) > 1));
      var drop = function () {
        lines.splice(i, 1);
        if (!lines.length) lines.push({ package: '', quantity: 1, custom_pieces: '' });
        errors = {};
        self.render();
      };
      /* Only confirm when something would actually be lost — a confirmation on
         an empty row is the kind of prompt people learn to tap through. */
      if (!hasData) return drop();
      openConfirm({
        title: 'Remove this package?',
        body: (l.quantity > 1 ? l.quantity + ' × ' : '') + (l.package || 'this line') +
          ' comes off the order. The price changes.',
        confirmLabel: 'REMOVE IT'
      }, drop);
    });

    self.render();
    return self;
  }

  /* A delivery time a person can read. The stamp is the phone's own, so it is local wall clock
     already; this only makes it look like a date rather than an ISO string. */
  function niceStamp(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    var h = Number(m[4]), ap = h >= 12 ? 'PM' : 'AM';
    if (h === 0) h = 12; else if (h > 12) h -= 12;
    return MON[Number(m[2]) - 1] + ' ' + Number(m[3]) + ' \u00b7 ' + h + ':' + m[5] + ' ' + ap;
  }

  /* =========================================================================
     DAY-AFTER TEXTS: ONE CUSTOMER AT A TIME (day-after-1, 2026-10-11)

     The day after a delivery HSF puts a finished text in front of Bray: the check-in, then the review
     request, and a thank-you for anyone who has already reviewed. Each customer is one screen with ONE next
     step, in the order the server sends them (customers HSF fixed something for, then the longest overdue).

       header   Customer: Nancy · Delivered by Silas · Saturday          (and "1 DAY OVERDUE" when it is)
       TEXT IT  the existing two-step Google Voice sheet: name and a large number with COPY NUMBER, then COPY
                MESSAGE & OPEN GOOGLE VOICE. The number stays up until it is dismissed.
       I SENT IT  the ONLY thing that records a send. Opening Google Voice or copying records nothing.

     After each terminal action the server is asked again, so the next customer (or this customer's review
     request, right after their check-in) loads from the same shared truth Lyle and Bray both read.
     This replaced the old follow-up sheet (a list of textareas) and the three-message review conversation.
     ========================================================================= */
  var DA_STEP = { FOLLOW_UP: 'TEXT 1 · CHECK-IN', REVIEW_REQUEST: 'REVIEW REQUEST', THANK_YOU: 'THANK-YOU' };
  var DA_SENT = { FOLLOW_UP: 'FOLLOW_UP_SENT', REVIEW_REQUEST: 'REVIEW_REQUEST_SENT', THANK_YOU: 'THANK_YOU_SENT' };
  var DA_TYPES = { FOLLOW_UP: 1, REVIEW_REQUEST: 1, THANK_YOU: 1 };
  function daFirstName(it) {
    var n = String(it.display_name || it.customer_name || '').trim().split(/\s+/)[0] || 'Customer';
    return n.charAt(0).toUpperCase() + n.slice(1);
  }
  function dayAfterOpen(stayOn) {
    state.da = { items: [], cur: null, went: {}, skipping: false, total: 0, d: null };
    openSheet({ title: 'Day-after texts', okLabel: null, cancelLabel: 'Close', staticActions: true,
      body: '<p class="empty">Loading…</p>' });
    return dayAfterLoad(stayOn || null, true);
  }
  function dayAfterLoad(stayOn, first) {
    return api('/operator/messages?type=DAY_AFTER').then(function (d) {
      var box = el('sheetBody');
      if (!box || !state.da) return;
      var items = (d.items || []).filter(function (i) { return DA_TYPES[i.type]; });
      state.da.d = d; state.da.items = items; state.da.skipping = false;
      if (first) state.da.total = items.length;
      var pick = stayOn ? items.filter(function (i) { return i.order_id === stayOn; })[0] : null;
      state.da.cur = pick || items[0] || null;
      if (!first && items.length > state.da.total) state.da.total = items.length;
      dayAfterPaint();
    }).catch(function (err) {
      var box = el('sheetBody');
      if (box) box.innerHTML = '<p class="err">Could not load these: ' + esc(err.message) + '</p>';
    });
  }
  function dayAfterPaint() {
    var box = el('sheetBody'), da = state.da;
    if (!box || !da) return;
    var it = da.cur, d = da.d || {};
    var viewAll = '<p class="da-viewall"><button type="button" class="btn btn--quiet btn--sm" data-act="da-viewall">VIEW ALL</button></p>';
    if (!it) {
      box.innerHTML = '<div id="daBody" data-da-empty="1"><p class="empty">Nobody is owed a day-after text right now.</p>' +
        (d.expired_count ? '<p class="sub">' + esc(String(d.expired_count)) + ' older ' + (d.expired_count === 1 ? 'delivery is' : 'deliveries are') +
          ' past ' + esc(String(d.window_days || 28)) + ' days and no longer offered. Open the order to text them.</p>' : '') +
        viewAll + '</div>';
      return;
    }
    var left = da.items.length;
    var pos = Math.max(1, (da.total || left) - left + 1);
    var by = it.driver_first_name && it.type !== 'THANK_YOU' ? ' · Delivered by ' + esc(it.driver_first_name) : '';
    var day = it.type === 'THANK_YOU' ? ' · Reviewed us' : (it.delivered_weekday ? ' · ' + esc(it.delivered_weekday) : '');
    var step = it.type;
    var key = it.key;
    var went = !!da.went[key];
    var blocked = it.blocked_reason;
    var nameTxt = daFirstName(it);
    var primary = function (act, label) { return '<button type="button" class="btn ' + (went ? 'btn--quiet' : 'btn--primary') +
      '" data-act="' + act + '" data-key="' + esc(key) + '">' + label + '</button>'; };
    var quiet = function (act, label, extra) { return '<button type="button" class="btn btn--quiet" data-act="' + act +
      '" data-key="' + esc(key) + '"' + (extra || '') + '>' + label + '</button>'; };
    var textBtn = blocked
      ? '<button type="button" class="btn btn--primary" data-act="da-fix" data-key="' + esc(key) + '">' +
          (blocked === 'PHONE NEEDED' ? 'ADD THE PHONE' : 'ADD THE NAME') + '</button>'
      : primary('da-text', 'TEXT IT');
    var sentBtn = blocked ? '' : '<button type="button" class="btn ' + (went ? 'btn--primary' : 'btn--quiet') +
      '" data-act="da-sent" data-key="' + esc(key) + '">I SENT IT</button>';
    var actions;
    if (da.skipping && step === 'FOLLOW_UP') {
      actions = '<label class="field"><span>Why are you skipping it?</span><textarea id="daSkipWhy" rows="3"></textarea></label>' +
        '<div class="rowcard-actions da-actions">' +
          '<button type="button" class="btn btn--primary" data-act="da-skip-go" data-key="' + esc(key) + '">SKIP IT</button>' +
          quiet('da-skip-back', 'BACK') + '</div>' +
        '<p class="sub">It stays on the record with your reason. Nothing is deleted.</p>';
    } else if (step === 'FOLLOW_UP') {
      actions = '<div class="rowcard-actions da-actions">' + textBtn + sentBtn +
        quiet('da-skip', 'SKIP') + quiet('da-snooze', 'SNOOZE') + quiet('da-issue', 'CUSTOMER HAS AN ISSUE') + '</div>' +
        '<p class="sub">SNOOZE holds this customer until tomorrow.</p>';
    } else if (step === 'REVIEW_REQUEST' && it.link_already_sent) {
      /* THE DRIVER ALREADY TEXTED THE LINK: nothing to send, so no TEXT IT and no I SENT IT. The context line above says
         who sent it and when; the only two things left to record are whether they reviewed, or to hold it. */
      actions = '<div class="rowcard-actions da-actions" data-da-linksent="1">' +
        quiet('da-reviewed', 'ALREADY REVIEWED') + quiet('da-notnow', 'NOT NOW') + '</div>' +
        '<p class="sub">No second request goes out. NOT NOW holds this until tomorrow.</p>';
    } else if (step === 'REVIEW_REQUEST') {
      actions = '<div class="rowcard-actions da-actions">' + textBtn + sentBtn +
        quiet('da-reviewed', 'ALREADY REVIEWED') + quiet('da-notnow', 'NOT NOW') + '</div>' +
        '<p class="sub">NOT NOW holds the request until tomorrow.</p>';
    } else {
      actions = '<div class="rowcard-actions da-actions">' + textBtn + sentBtn + '</div>';
    }
    box.innerHTML = '<div id="daBody" data-da-step="' + esc(step) + '" data-da-order="' + esc(it.order_id) + '">' +
      '<p class="sub da-pos">' + esc(String(pos)) + ' of ' + esc(String(Math.max(da.total || 0, pos))) + '</p>' +
      '<p class="da-head" id="daHead"><strong>Customer: ' + esc(nameTxt) + '</strong>' + by + day +
        (it.overdue_words ? ' <span class="pill pill--warn" id="daOverdue">' + esc(it.overdue_words) + '</span>' : '') + '</p>' +
      (it.in_person_says ? '<p class="sub da-ctx" id="daCtx">' + esc(it.in_person_says) + '</p>' : '') +
      '<h3 class="da-step">' + esc(DA_STEP[step] || step) + '</h3>' +
      (blocked === 'PHONE NEEDED'
        ? '<p class="note-inline note-inline--warn">NO PHONE NUMBER on this order. Add it, then text them.</p>'
        : (blocked ? '<p class="note-inline note-inline--warn">' + esc(lastNameNeededWords()) + '</p>' : '')) +
      (it.draft ? '<p class="da-text" id="daText">' + esc(it.draft) + '</p>' : '') +
      actions + viewAll +
      (d.expired_count ? '<p class="sub">' + esc(String(d.expired_count)) + ' older ' + (d.expired_count === 1 ? 'delivery is' : 'deliveries are') +
        ' past ' + esc(String(d.window_days || 28)) + ' days and no longer offered.</p>' : '') +
      '</div>';
  }
  function daCur(t) {
    var da = state.da, key = t && t.getAttribute('data-key');
    if (!da || !da.cur || (key && da.cur.key !== key)) return null;
    return da.cur;
  }
  /* Whatever happens, the next thing is asked of the server: the shared queue is the only truth. */
  function daAfter(it, toastWords, stay) {
    if (toastWords) toast(toastWords);
    if (state.screen === 'today') renderToday({ quiet: true });
    if (state.screen === 'messages') loadMessages();
    return dayAfterLoad(stay ? it.order_id : null, false);
  }
  function dayAfterAction(act, t) {
    var it = daCur(t);
    if (act === 'dayafter-open') { dayAfterOpen(t.getAttribute('data-id') || null); return true; }
    if (act === 'da-viewall') { closeSheet(); openMessages(''); return true; }
    if (!it) { toast('That one is no longer on the list'); if (state.da) dayAfterLoad(null, false); return true; }
    var text = it.draft || '';
    if (act === 'da-fix') { closeSheet(); openOrderSheet(it.order_id); return true; }
    if (act === 'da-text') {
      /* Copies the words and opens Google Voice behind the two-step sheet. Nothing is recorded by this. */
      textInGoogleVoice(text, it.phone, it.display_name || it.customer_name || null).then(function (went) {
        if (went && state.da) { state.da.went[it.key] = true; dayAfterPaint(); }
      });
      return true;
    }
    if (act === 'da-sent') {
      api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, type: DA_SENT[it.type],
        body_text: text, confirm_sent: true, channel: 'SMS' } }).then(function (r) {
        /* The check-in done, the same customer's review request is the next screen (if they are eligible). */
        return daAfter(it, r && r.already ? 'Already recorded as sent' + (r.by ? ' by ' + msgqWho(r.by) : '') : 'Recorded as sent',
          it.type === 'FOLLOW_UP');
      }).catch(function (e) { toast('Not recorded: ' + e.message); });
      return true;
    }
    if (act === 'da-skip') { state.da.skipping = true; dayAfterPaint(); var w = el('daSkipWhy'); if (w) w.focus(); return true; }
    if (act === 'da-skip-back') { state.da.skipping = false; dayAfterPaint(); return true; }
    if (act === 'da-skip-go') {
      var why = String((el('daSkipWhy') || {}).value || '').trim();
      if (!why) { toast('A reason is required'); return true; }
      api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, skip: true, reason: why } })
        .then(function () { return daAfter(it, 'Skipped, the reason is on the record', true); })
        .catch(function (e) { toast('Not recorded: ' + e.message); });
      return true;
    }
    if (act === 'da-snooze') {
      api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, snooze: true } })
        .then(function () { return daAfter(it, 'Back tomorrow', false); })
        .catch(function (e) { toast('Not recorded: ' + e.message); });
      return true;
    }
    if (act === 'da-issue') {
      api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, outcome: 'PROBLEM' } })
        .then(function () { return daAfter(it, 'Recorded. It is on TODAY as something to fix', false); })
        .catch(function (e) { toast('Not recorded: ' + e.message); });
      return true;
    }
    if (act === 'da-reviewed') {
      /* They have already reviewed us: the request stops for good, and one thank-you becomes due. */
      api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, review: 'ALREADY_REVIEWED' } })
        .then(function () { return daAfter(it, 'Recorded. A thank-you is next', true); })
        .catch(function (e) { toast('Not recorded: ' + e.message); });
      return true;
    }
    if (act === 'da-notnow') {
      api('/operator/comms', { method: 'POST', body: { order_id: it.order_id, review: 'NOT_NOW' } })
        .then(function () { return daAfter(it, 'Held until tomorrow', false); })
        .catch(function (e) { toast('Not recorded: ' + e.message); });
      return true;
    }
    return false;
  }

  /* SENT, AND WAITING ON AN ANSWER.
   *
   * Without this, recording what a customer said back means finding their order. It is deliberately below
   * the list of people still owed a message, because sending is the job and answering is the follow-on. */
  function followUpAwaitingBlock(d) {
    var rows = (d && d.awaiting_reply) || [];
    if (!rows.length) return '';
    return '<h3 class="sub" style="margin-top:18px">Sent — what did they say?</h3>' +
      rows.map(function (a) {
        return '<div class="rowcard">' +
          '<strong>' + esc(a.customer_name || 'Customer') + '</strong>' +
          '<br><span class="sub">Checked in ' + esc(niceStamp(a.sent_at)) + '</span>' +
          '<div class="rowcard-actions">' +
            outcomeBtn(a.order_id, 'ALL_GOOD', 'ALL GOOD') +
            outcomeBtn(a.order_id, 'PROBLEM', 'CUSTOMER HAS AN ISSUE') +
            outcomeBtn(a.order_id, 'NO_REPLY', 'NO REPLY') +
          '</div>' +
        '</div>';
      }).join('');
  }

  /* One button per outcome, because the three answers are equally ordinary. */
  function outcomeBtn(orderId, outcome, label) {
    return '<button type="button" class="btn btn--quiet btn--sm" data-act="followup-outcome" ' +
      'data-id="' + esc(orderId) + '" data-outcome="' + esc(outcome) + '">' + esc(label) + '</button>';
  }

  function outcomeWords(type) {
    if (type === 'FOLLOW_UP_ALL_GOOD') return 'They said it was fine.';
    if (type === 'FOLLOW_UP_PROBLEM') return 'They reported a problem.';
    if (type === 'FOLLOW_UP_NO_REPLY') return 'No reply — which is normal.';
    return 'Recorded.';
  }

  function openOrderSheet(orderId) {
    api('/operator/orders/' + orderId).then(function (d) {
      var o = d.order;
      var finished = !orderIsActive(o);
      var driverOptions = [{ value: '', label: 'No preference' }].concat(
        (state.roster || []).filter(function (r) {
          var role = String(r.role || '').toUpperCase();
          return role === '' || role === 'DRIVER' || role === 'BOTH';
        }).map(function (r) { return { value: r.id, label: r.display_name }; }));

      /* WHO DELIVERED IT (P5A, 2026-09-20).
       *
       * The owner opened old orders and could not tell which driver delivered them. The first
       * version of this answered him at the BOTTOM of the sheet, under fifteen editable fields
       * and the correction reason — which is the same complaint with extra scrolling. It belongs
       * with the order's other FACTS, above the form, because that is what it is: something HSF
       * knows about this delivery, not something anybody types.
       *
       * Three different sentences for three different claims — a delivery the app saw, a round
       * somebody was merely assigned, and no record at all. See _lib/delivered-by.mjs. It is left
       * out entirely for an order nobody has taken yet, where "not recorded" states the obvious.
       * The day after sits with it (below), in words. */
      var attribution = '';
      /* NO PACKAGE CHOSEN (intake-no-package-1): said first, in the sheet where it is fixed. Choosing the
         package (or Custom) below and saving is the fix; the TODAY card clears by itself. */
      if (d.no_package) {
        attribution += '<div class="note note--warn" data-no-package-banner><strong>' + esc(d.no_package_words || 'NO PACKAGE CHOSEN') + '</strong>' +
          '<p class="sub">This order came through without a package, so it has no price and cannot be planned. ' +
          'Ask what they want, then pick the package (or Custom) below and save.' +
          (d.no_package_fill_hint ? ' Their note mentions filling a space, so Fill My Space may be what they want. Ask first: nothing has been set.' : '') +
          '</p></div>';
      }
      if (d.delivered_by_words && (finished ||
          (d.delivered_by && d.delivered_by.basis !== 'UNKNOWN'))) {
        attribution +=
          '<div class="note-inline">' +
            '<strong>' + esc(d.delivered_by_words.label) + ': ' +
            esc(d.delivered_by_words.value) + '</strong>' +
            (d.delivered_by && d.delivered_by.delivered_at
              ? '<br><span class="sub">' + esc(niceStamp(d.delivered_by.delivered_at)) + '</span>' : '') +
            (d.delivered_by_words.note
              ? '<br><span class="sub">' + esc(d.delivered_by_words.note) + '</span>' : '') +
          '</div>';
      }

      /* MOVE TO A DAY (5.0H.120.7): propose another day by text; the order waits in the waiting box for the answer. */
      if (!finished) {
        attribution += '<div class="rowcard-actions" style="margin:0 0 10px"><button type="button" class="btn btn--quiet btn--sm" data-act="newday-open" data-id="' +
          esc(o.id) + '">MOVE TO A DAY</button></div>';
      }

      /* THE DAY AFTER FOR THIS DELIVERY (day-after-1): the check-in, the review request and the thank-you as one
         block, in words, with the one button that does the next thing. A customer with a problem is asked
         about the problem, not for a review (the case hides the request until it is resolved). Once the
         check-in has gone out, what the customer said back is the question: "no reply" is one of the three
         answers, because it is what usually happens and it is not a failure. */
      if (d.follow_up && (d.follow_up.step || d.follow_up.sent_at || d.follow_up.review_state === 'REQUEST_SENT' ||
          d.follow_up.thank_you_sent_at || d.follow_up.issue_open)) {
        var fu = d.follow_up;
        var reviewLine = fu.review_state === 'REQUEST_SENT' ? 'Review request sent ' + niceStamp(fu.review_sent_at)
          : (fu.review_state === 'ALREADY_REVIEWED' ? 'They have already reviewed us'
            : (fu.review_state === 'LINK_ALREADY_SENT' ? (fu.in_person_says || 'Review link already sent by the driver.')
            : (fu.review_state === 'ISSUE_OPEN' ? 'Review request waits until the issue is resolved'
              : (fu.review_state === 'NOT_NOW' ? 'Review request held until tomorrow' : ''))));
        attribution += '<div class="note-inline" data-dayafter="' + esc(fu.step || 'NONE') + '">' +
          (fu.sent_at
            ? '<strong>Checked in ' + esc(niceStamp(fu.sent_at)) + '</strong>' +
              (fu.outcome
                ? '<br><span class="sub">' + esc(outcomeWords(fu.outcome)) + '</span>'
                : '<br><span class="sub">Nothing recorded about what they said back.</span>' +
                  '<div class="rowcard-actions" style="margin-top:8px">' +
                    outcomeBtn(o.id, 'ALL_GOOD', 'ALL GOOD') +
                    outcomeBtn(o.id, 'PROBLEM', 'CUSTOMER HAS AN ISSUE') +
                    outcomeBtn(o.id, 'NO_REPLY', 'NO REPLY') +
                  '</div>')
            : '<strong>' + (fu.step === 'THANK_YOU' ? 'A thank-you is owed' : (fu.step === 'REVIEW_REQUEST' ? (fu.link_already_sent ? 'Review link already sent' : 'Ask for a review') : (fu.step ? 'Check in about this delivery' : 'Day after'))) + '</strong>') +
          (reviewLine ? '<br><span class="sub">' + esc(reviewLine) + '</span>' : '') +
          (fu.step
            ? '<br><button type="button" class="btn btn--quiet" data-act="dayafter-open" data-id="' + esc(o.id) +
              '" style="margin-top:10px">OPEN THE DAY-AFTER TEXT</button>'
            : '') +
        '</div>';
      }

      /* THREE TRUTHS, APART (FILL MY SPACE, 0082). The planning estimate, the actual delivered
         count and the final price are three rows, and only the last two ever say "final". */
      var ct = d.custom_truth || null;
      var fillOrder = !!(ct && ct.fill_mode === 'FILL_SPACE');
      var fillTruth = fillOrder
        ? '<div class="note-inline fill-truth" data-fill-truth>' +
            '<strong>FILL MY SPACE</strong> \u2014 fill the customer\u2019s rack/space completely' +
            '<dl class="kvlist" style="margin-top:8px">' +
              '<div class="kv" data-truth="estimate"><dt>Planning estimate</dt><dd>' +
                (ct.planning_estimate_pieces ? '~' + esc(String(ct.planning_estimate_pieces)) + ' (truck capacity only)'
                                             : 'None yet (truck capacity only)') + '</dd></div>' +
              '<div class="kv" data-truth="actual"><dt>Actual delivered count</dt><dd><strong>' +
                (ct.actual_count ? esc(String(ct.actual_count)) : 'TBD') + '</strong>' +
                (ct.count_basis === 'SPACE_FULL' ? ' (SPACE FULL)' : (ct.count_basis === 'CUSTOMER_SAID_STOP' ? ' (customer said stop)' : '')) +
              '</dd></div>' +
              '<div class="kv" data-truth="final"><dt>Final price</dt><dd><strong>' +
                (ct.final_price_display ? '$' + esc(ct.final_price_display) : 'TBD') + '</strong></dd></div>' +
            '</dl></div>'
        : '';
      var fillEstimated = fillOrder && !ct.final_price_display && !customLineUncounted(d.items) &&
        (o.amount_override_cents === null || o.amount_override_cents === undefined);
      var body =
        (referrals[o.id] ? '<p class="ref-banner">' + refBadge(o.id) + '</p>' : '') +
        (fillEstimated
          ? '<div class="pricebox pricebox--unpriced" id="priceBox">' +
              '<strong id="priceNow">Final price TBD</strong>' +
              '<span id="priceBasis">Fill my space \u2014 set by the driver\u2019s actual count.</span>' +
            '</div>'
          : '') +
        (fillEstimated ? ''
        : customLineUncounted(d.items) && (o.amount_override_cents === null || o.amount_override_cents === undefined)
          ? '<div class="pricebox pricebox--unpriced" id="priceBox">' +
              '<strong id="priceNow">Not priced yet</strong>' +
              '<span id="priceBasis">Fill my space — quantity TBD until the driver counts it. ' +
                'Enter an estimated piece count below to plan the load.</span>' +
            '</div>'
          : '<div class="pricebox" id="priceBox">' +
              '<strong id="priceNow">$' + esc(d.pricing.amount_due_display || '—') + '</strong>' +
              '<span id="priceBasis">' + esc(priceBasisWords(d.pricing.basis)) + '</span>' +
            '</div>') +
        (finished ? '<p class="note-inline"><strong>This job is finished.</strong> ' +
          'Changing it is a correction: the original delivery record is kept and your reason is logged.</p>' : '') +
        fillTruth +
        attribution +
        fieldHtml('o_name', 'Customer name', o.customer_name) +
        titlePickerHtml('o_title', o.title, d.name_truth) +
        fieldHtml('o_phone', 'Phone', o.phone, { type: 'tel' }) +
        fieldHtml('o_email', 'Email', o.email, { type: 'email' }) +
        fieldHtml('o_address', 'Address', o.address) +
        '<div class="row">' +
          fieldHtml('o_requested', 'Requested date', o.requested_date, { type: 'date' }) +
          fieldHtml('o_planned', 'Planned date', o.planned_date, { type: 'date' }) +
        '</div>' +
        '<div class="pkglines" id="o_lines"></div>' +
        selectHtml('o_service', 'Stacked or dumped', o.service, SERVICES) +
        /* REAL TIMES, AND THEY REACH THE PLANNER. The dropdown that used to be
           here offered MORNING / AFTERNOON / EVENING, none of which
           `commitmentInterval` reads as a constraint — so a "preference" set
           here changed nothing about the route. */
        timeWindowHtml('o_from', 'o_to', o.time_commitment || o.time_window) +
        selectHtml('o_home', 'Expected home', o.expected_home, ['', 'YES', 'NO', 'UNKNOWN']) +
        fieldHtml('o_place', 'Placement / access', o.placement_access) +
        selectHtml('o_review', 'Review context', o.review_status, ['', 'ASK', 'ALREADY', 'DO_NOT_ASK']) +
        selectHtml('o_pay', 'Payment preference', o.payment_preference,
          ['', 'CASH', 'CHECK', 'VENMO', 'ZELLE']) +
        selectHtml('o_pref_driver', 'Referred by / goes with (driver)',
          o.preferred_driver_id, driverOptions) +
        '<p class="sub">When the days are mapped, this delivery goes with that driver on any day he is driving. If he is not driving, you are told and nothing moves.</p>' +
        fieldHtml('o_override', 'Amount override (leave blank to use the standard price)',
          o.amount_override_cents === null || o.amount_override_cents === undefined
            ? '' : (o.amount_override_cents / 100).toFixed(2), { inputmode: 'decimal' }) +
        fieldHtml('o_override_why', 'Why override?', o.amount_override_reason) +
        fieldHtml('o_notes', 'Notes', o.notes, { textarea: true }) +
        /* COMPLETED IS A RECORD, NOT A WORD (Revenue Truth 2). Choosing COMPLETED here wrote no
           delivery and no money, and two real sales fell out of revenue that way. An open order
           is completed by recording the delivery below; COMPLETED stays listed only on an order
           that already is. */
        selectHtml('o_status', 'Status', o.order_status,
          o.order_status === 'COMPLETED'
            ? ['NEW', 'ACKNOWLEDGED', 'SCHEDULED', 'ASSIGNED', 'COMPLETED', 'CANCELED']
            : ['NEW', 'ACKNOWLEDGED', 'SCHEDULED', 'ASSIGNED', 'CANCELED']) +
        (o.order_status === 'COMPLETED' && d.delivery_record && !d.delivery_record.recorded
          ? '<div class="rowcard" style="margin-top:12px"><span class="pill pill--warn">NO MONEY RECORDED</span>' +
              '<p class="rowcard-meta">Marked completed, but nothing says what was delivered or paid, ' +
              'so this sale is not in revenue.</p>' +
              '<div style="margin-top:8px"><button type="button" class="btn btn--sm" ' +
              'data-act="past-delivery" data-id="' + esc(o.id) + '">RECORD THE DELIVERY</button></div></div>'
          : '') +
        (finished ? fieldHtml('o_reason', 'Reason for this correction (required)', '') : '') +
        '<p class="sub">Source: ' + esc(o.source_type || 'manual') +
          (d.assignment ? ' · on the ' + esc(d.assignment.route_date) + ' route' : '') + '</p>' +

        /* THE RARE ONE, KEPT RARE.

           Only offered for work that has not finished in the app, because that
           is the only situation it describes. It sits below everything else and
           is styled quietly on purpose: it is a real and occasionally necessary
           action, and it should never be the easy way out of a normal day. */
        (finished ? ''
          : '<details class="det" style="margin-top:14px">' +
              '<summary>This was already delivered without the app</summary>' +
              '<p class="sub" style="margin-top:8px">Only for wood that genuinely went out ' +
                'without going through a driver\u2019s phone. It records the delivery and the ' +
                'money honestly and records no timings, because nobody measured it.</p>' +
              '<button type="button" class="btn btn--ghost btn--sm" data-act="past-delivery" ' +
                'data-id="' + esc(o.id) + '">RECORD PAST DELIVERY</button>' +
            '</details>' +
            /* DELETE, FOR AN ORDER STILL BEING REVIEWED (owner-review-train-3, owner 2026-10-08: "a delete button would help when
               reviewing"). Only while nothing has happened to it: not scheduled, not on a route. It is the server's ARCHIVE:
               gone from every list, kept in the history, restorable, and refused (in words) for anything routed or paid. */
            ((o.order_status === 'NEW' || o.order_status === 'ACKNOWLEDGED') && !d.assignment && !finished
              ? '<div class="deleteorder"><button type="button" class="btn btn--quiet btn--sm" data-act="delete-order" data-id="' + esc(o.id) +
                  '">DELETE THIS ORDER</button><p class="sub">Not scheduled yet. It leaves your lists and stays in the history.</p></div>'
              : '') +
            /* CANCELLING A DELIVERY IS A THING PEOPLE DO (5.0H.78).
             *
             * It has been possible since 5.0H.21 and findable by nobody: you set
             * the Status dropdown — twelve fields down a form, between
             * COMPLETED and nothing — to CANCELED, and the software did the
             * right and rather clever thing with the driver who is already out.
             * Lyle would never have found it, and asked Bray instead, which is
             * the exact failure this pass exists to remove.
             *
             * Same shape as RECORD PAST DELIVERY above: visible, named in the
             * words a person would use, behind one tap, and never the easy way
             * out of a normal day. The reason is asked for because a
             * cancellation is a thing you will want to explain in November.
             */
            '<details class="det" style="margin-top:14px">' +
              '<summary>This delivery is not happening</summary>' +
              '<p class="sub" style="margin-top:8px">The customer called it off, or it is ' +
                'not going out for some other reason. The order stays in the day\u2019s ' +
                'history so you can see it was booked and that it was called off.</p>' +
              fieldHtml('o_cancel_why', 'Why (kept on the record)', '') +
              '<button type="button" class="btn btn--danger btn--sm" data-act="cancel-order" ' +
                'data-id="' + esc(o.id) + '">CANCEL THIS DELIVERY</button>' +
            '</details>');

      var sheet = openSheet({
        title: o.customer_name || 'Order',
        subtitle: finished ? 'Completed job — correction only' : 'Edit and save',
        body: body,
        okLabel: finished ? 'SAVE CORRECTION' : 'SAVE',
        focus: '#o_name',
        onSave: function () {
          if (!editor.validate()) {
            editor.render();
            return Promise.reject(new Error('Fix the package line marked in red, then save.'));
          }
          if (editor.isEmpty()) {
            return Promise.reject(new Error('An order needs at least one package.'));
          }
          /* THE WINDOW IS SETTLED BEFORE ANYTHING IS SENT (5.0H.58, Phase 2).
             A reversed pair is refused here, beside the box, with nothing
             saved and both typed values still on screen. */
          var wv = windowVerdict(val('o_from'), val('o_to'));
          if (!wv.ok) {
            markMissing([{ field: wv.field === 'from' ? 'o_from' : 'o_to', says: wv.says }]);
            paintWindowPreview('o_from', 'o_to');
            var we = new Error(wv.says);
            we.handled = true;
            return Promise.reject(we);
          }
          markMissing([]);
          var payload = {
            /* The revision this form was opened at. If someone else saved in
               the meantime the server refuses the whole edit and says RELOAD
               REQUIRED, instead of quietly overwriting their decision. */
            expected_revision: o.revision,
            items: editor.items(),
            /* FILL MY SPACE survives every save: the sheet sends what the checkbox says. */
            fill_mode: editor.fillMode(),
            customer_name: val('o_name'), phone: val('o_phone'), email: val('o_email'),
            address: val('o_address'), requested_date: val('o_requested') || null,
            planned_date: val('o_planned') || null,
            service: val('o_service') || null,
            /* Both fields carry the same sentence. `time_commitment` is the one
               the optimizer, the approval preflight and the mid-day repair all
               read; `time_window` is what the order cards display. They were
               allowed to disagree before, which is how a card could show a time
               the route knew nothing about. */
            time_window: timeWindowValue('o_from', 'o_to', o.time_commitment || o.time_window),
            time_commitment: timeWindowValue('o_from', 'o_to', o.time_commitment || o.time_window),
            expected_home: val('o_home') || null, placement_access: val('o_place') || null,
            review_status: val('o_review') || null, payment_preference: val('o_pay') || null,
            preferred_driver_id: val('o_pref_driver') || null,
            amount_override_cents: val('o_override') === '' ? null : val('o_override'),
            amount_override_reason: val('o_override_why') || null,
            notes: val('o_notes') || null, order_status: val('o_status') || null
          };
          /* THE TITLE ONLY TRAVELS WHEN SOMEBODY CHANGED IT (owner rule 2026-10-06), so saving an
             unrelated field never rewrites a legacy honorific nobody touched. */
          if (val('o_title') !== pickerTitle(o.title)) payload.title = val('o_title') || null;
          if (finished) {
            if (!val('o_reason')) return Promise.reject(new Error('A reason is required to correct a finished job.'));
            payload.correction_reason = val('o_reason');
          }
          if (state.online === false) return Promise.reject(new Error('OFFLINE — nothing was sent. Your edits are still on screen.'));
          return api('/operator/orders/' + orderId, { method: 'PATCH', body: payload })
            .catch(function (err) {
              /* A refusal that names one of the two time boxes is shown there
                 rather than as a sentence under the button. */
              if (markServerField(err, 'o_from', 'o_to')) { err.handled = true; }
              throw err;
            })
            .then(function (res) {
              refreshReferrals(true);   /* a referrer named or cleared shows its sticker at once */
              /* A MOVED ADDRESS THAT IS NOW A LONG DRIVE IS SAID HERE (OS1): the minutes, the
                 suggested fee and where the one decision lives. */
              var far = res.distance && res.distance.needs_decision && res.distance.says;
              toast((res.corrected_record ? 'Correction saved and logged' : 'Saved') +
                (far ? '. ' + res.distance.says : ''));
              /* A CANCELLATION IS NOT JUST A SAVE (5.0H.21).

                 The record changing is the easy half. The half that costs money
                 is a driver still holding the stop, and a green "Saved" tells
                 nobody that. The server worked out whether anyone is out there;
                 this shows the answer instead of leaving the Operator to
                 remember to check ROUTES. */
              if (res.canceled && res.cancellation) {
                var c = res.cancellation;
                openInfo(c.driver_already_out
                  /* openInfo escapes its own title; esc() here would print
                     an apostrophe as &#39; in a driver's name. */
                  ? 'Cancelled — ' + (c.driver_name || 'the driver') + ' is already out'
                  : 'Cancelled',
                  '<p>' + esc(c.what_to_do) + '</p>' +
                  (c.stops_canceled
                    ? '<p class="sub">The stop was taken off ' +
                      (c.stops_canceled === 1 ? 'the route' : c.stops_canceled + ' routes') +
                      '. It stays in the day\'s history so you can see what was ' +
                      'booked and that it was called off.</p>'
                    : ''));
              }
              if (res.needs_reapproval) {
                openInfo('This route needs re-approving',
                  '<p>You changed something that affects the route (' +
                  esc((res.changed || []).join(', ')) + '). The driver keeps what they already ' +
                  'downloaded until you approve the day again with APPROVE &amp; SEND at the ' +
                  'top of ROUTES.</p>');
              }
              loadOrders();
            });
        }
      });

      /* The package lines, live-priced by the server's own pricer. The box at
         the top keeps showing what this order is SAVED at, so the Operator can
         always see what changed against what is on file. */
      var editor = LineEditor(sheet.querySelector('#o_lines'), d.items, {
        fillMode: o.fill_mode,
        finalDisplay: ct && ct.final_price_display ? ct.final_price_display : null,
        service: function () { return val('o_service'); },
        override: function () { return val('o_override') === '' ? null : val('o_override'); },
        requirePackage: true
      });
      ['o_service', 'o_override'].forEach(function (id) {
        var node = sheet.querySelector('#' + id);
        if (!node) return;
        node.addEventListener('change', function () { editor.reprice(); });
        node.addEventListener('input', function () { editor.reprice(); });
      });
    }).catch(function (err) { toast('Could not open: ' + err.message); });
  }

  /* A new order is the same shape, minus the history. */
  /* THE KEY, AT THE TOP OF THE FORM (Part 22). Two lines, no explanation
     needed: the shape of the star and the word beside it both say which is
     which, so it does not rely on telling red from yellow. */
  var ORDER_KEY_HTML =
    '<div class="fkey">' +
      '<span><span class="fmark fmark--req" aria-hidden="true">\u2605</span>' +
        '<strong>Required</strong> — HSF cannot deliver without it</span>' +
      '<span><span class="fmark fmark--help" aria-hidden="true">\u2605</span>' +
        '<strong>Helpful</strong> — better delivery, but optional</span>' +
    '</div>';

  /* WHAT IS STILL MISSING, BY NAME (Part 27). "Invalid order" tells a person
     nothing; "Needs a delivery address" tells them exactly what to type. */
  function missingRequired(o) {
    /* EACH MISSING THING KNOWS WHICH BOX IT BELONGS TO (5.0H.55, Part 4), so
       the message can be put beside the field instead of in a paragraph at the
       bottom of a form longer than a phone screen. */
    var missing = [];
    var need = function (cond, field, says) {
      if (cond) missing.push({ field: field, says: says });
    };
    /* SHORTER, BECAUSE THESE SIT UNDER THE BOX (5.0H.56 continuation, Item 6).

       When these messages lived in a paragraph at the bottom of the form they
       had to re-establish which field they were about, and explain themselves
       — "Needed — a driver may have to ring them." Now that each one is
       rendered directly beneath the box it belongs to, the field label has
       already said what it is, and the reasoning is a line of text between a
       person and finishing the order.

       They still say WHY rather than just "required", because that is what
       makes somebody willing to go and find a phone number instead of
       inventing one. The reason is just no longer a sentence about drivers. */
    need(!o.customer_name, 'n_name', 'Needed — who is this for?');
    need(!o.phone, 'n_phone', 'Needed to reach the customer.');
    need(!o.address, 'n_address', 'Needed to plan the stop.');
    need(!o.items || !o.items.length, 'n_lines', 'Add at least one package.');
    need(!o.service, 'n_service', 'Choose stacked or dumped.');
    need(!o.requested_date, 'n_requested', 'Which day is this for?');
    /* Only when somebody has said this customer genuinely needs a time. */
    need(o.hard_time && !o.time_window, 'n_from',
         'You marked this customer as needing a specific time.');
    return missing;
  }

  /* MARK THE FIELDS, AND TAKE THE PERSON TO THE FIRST ONE.
   *
   * Not colour alone: `aria-invalid` and `aria-describedby` carry the same fact
   * to a screen reader, and the words sit under the box where somebody typing
   * will actually read them. */
  function markMissing(missing) {
    Array.prototype.forEach.call(
      document.querySelectorAll('#opSheet .fieldmsg'), function (n) { n.remove(); });
    Array.prototype.forEach.call(
      document.querySelectorAll('#opSheet .field--bad'), function (n) {
        n.classList.remove('field--bad');
        var i = n.querySelector('input,select,textarea');
        if (i) { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); }
      });

    var first = null;
    missing.forEach(function (m) {
      var node = document.getElementById(m.field);
      if (!node) return;
      /* WHICH ELEMENT WEARS THE MARK.
       *
       * Every real field is inside its own <label>. The package editor is not —
       * it is a bare div — and the first version fell back to `parentNode`,
       * which for that div is the FORM. Marking the form put a red border on
       * every input inside it, including the ones a person had already filled
       * in correctly. A validation style that marks correct answers is worse
       * than none.
       *
       * So the fallback is the element itself, never an ancestor. */
      var host = node.closest ? node.closest('label') : null;
      if (!host) host = node;
      host.classList.add('field--bad');
      var msgId = m.field + '_msg';
      var msg = document.createElement('p');
      msg.className = 'fieldmsg';
      msg.id = msgId;
      msg.textContent = m.says;
      host.appendChild(msg);
      if (node.setAttribute && node.tagName !== 'DIV') {
        node.setAttribute('aria-invalid', 'true');
        node.setAttribute('aria-describedby', msgId);
      }
      if (!first) first = node;
    });

    if (first) {
      if (first.scrollIntoView) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (first.focus) setTimeout(function () { try { first.focus(); } catch (e) { /* fine */ } }, 320);
    }
    return first;
  }

  function openNewOrderSheet() {
    var draft = loadDraft() || {};
    var hasDraft = Object.keys(draft).some(function (k) {
      return k === 'n_items' ? (draft.n_items || []).length > 0 : String(draft[k] || '').trim();
    });
    /* One idempotency id per opened form — see the submission_id note below. */
    var submissionId = 'op-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    openSheet({
      title: 'New order',
      subtitle: 'For an order that came in by phone or text',
      okLabel: 'CREATE ORDER',
      focus: '#n_name',
      body:
        /* Something typed before and never sent comes back labelled, so a
           half-finished order is never mistaken for a saved one. */
        (hasDraft
          ? '<p class="note-inline"><strong>UNSAVED DRAFT</strong> This was typed but never ' +
            'created. Finish it and tap CREATE ORDER, or throw it away.</p>' +
            '<button type="button" class="btn btn--danger btn--sm" data-act="discard-draft">DISCARD THIS DRAFT</button>'
          : '') +
        ORDER_KEY_HTML +
        fieldHtml('n_name', 'Customer name', draft.n_name, { req: true }) +
        titlePickerHtml('n_title', draft.n_title || '', null) +
        fieldHtml('n_phone', 'Phone', draft.n_phone, { type: 'tel', req: true }) +
        fieldHtml('n_address', 'Delivery address', draft.n_address, { req: true }) +
        '<label class="field field--req"><span>Package and quantity' +
          '<span class="fmark fmark--req" aria-hidden="true">\u2605</span>' +
          '<span class="fmark-t">Required</span></span></label>' +
        '<div class="pkglines" id="n_lines"></div>' +
        selectHtml('n_service', 'Stacked or dumped', draft.n_service, SERVICES, { req: true }) +
        fieldHtml('n_requested', 'Delivery date', draft.n_requested, { type: 'date', req: true }) +
        /* TIMING IS THE ONE THAT NEEDS NUANCE (Part 24). Most customers are
           flexible, and making them invent a window is how a plan ends up
           carrying promises nobody made. Blank means flexible. Tick the box and
           the interval becomes a real operational promise. */
        '<label class="field field--check"><input type="checkbox" id="n_hardtime"' +
          (draft.n_hardtime ? ' checked' : '') + '>' +
          '<span>This customer needs a specific time</span></label>' +
        timeWindowHtml('n_from', 'n_to', draft.n_window, { help: true }) +
        fieldHtml('n_place', 'Stack location / access notes', draft.n_place, { help: true }) +
        fieldHtml('n_pay', 'Payment preference', draft.n_pay, { help: true }) +
        fieldHtml('n_email', 'Email', draft.n_email, { type: 'email', help: true }) +
        fieldHtml('n_notes', 'Order notes', draft.n_notes, { help: true, textarea: true, rows: 2 }) +
        /* THE QUESTION HARLAN SHOULD NEVER HAVE TO ASK (5.0H.55, Part 3):
           am I creating the real order, or just saving what I know?
           There is no SAVE DRAFT button because there is nothing to press —
           every keystroke is already kept. Adding one would be a second way to
           do something that happens by itself. So the screen answers the
           question instead of offering redundant work. */
        '<p class="sub sub--kept">Kept as you type. Closing this loses nothing; ' +
          'CREATE ORDER is what puts it on a Saturday.</p>' +
        '<p class="sub">A repeat of the same customer and order within a few days is detected ' +
          'as a duplicate instead of becoming a second delivery.</p>',
      onSave: function () {
        /* A package line that is TYPED WRONG is a different thing from no
           package at all: the first is a mistake to correct in place, the
           second is simply a required field nobody has filled in yet, and it
           is named with the others below. Validating an empty editor would
           report the wrong one. */
        if (!newEditor.isEmpty() && !newEditor.validate()) {
          newEditor.render();
          return Promise.reject(new Error('Fix the package line marked in red, then create the order.'));
        }
        var nwv = windowVerdict(val('n_from'), val('n_to'));
        if (!nwv.ok) {
          markMissing([{ field: nwv.field === 'from' ? 'n_from' : 'n_to', says: nwv.says }]);
          paintWindowPreview('n_from', 'n_to');
          var nwe = new Error(nwv.says);
          nwe.handled = true;
          return Promise.reject(nwe);
        }
        var body = {
          source_type: 'MANUAL',
          /* One id per open form. A double-tapped CREATE, or a retry after the
             connection dropped, is the same submission — not a second order. */
          submission_id: submissionId,
          customer_name: val('n_name'), title: val('n_title') || null,
          phone: val('n_phone'), address: val('n_address'),
          items: newEditor.items(), fill_mode: newEditor.fillMode(), service: val('n_service'),
          requested_date: val('n_requested') || null,
          time_window: timeWindowValue('n_from', 'n_to', draft.n_window),
          placement_access: val('n_place') || null,
          source_timestamp: new Date().toISOString()
        };
        /* An empty package list is a MISSING REQUIRED FIELD like any other, and
           is named alongside the rest rather than as its own separate refusal —
           being told one thing at a time is how a person ends up submitting a
           form four times. */
        if (newEditor.isEmpty()) body.items = [];
        body.hard_time = !!(document.getElementById('n_hardtime') || {}).checked;
        body.payment_preference = val('n_pay') || null;
        body.email = val('n_email') || null;
        body.notes = val('n_notes') || null;
        /* A TIME TYPED HERE IS A PROMISE, whether or not the box above is
           ticked. Somebody who writes "between 5 and 10" has been told
           something by a customer; requiring a second tick before the planner
           was allowed to know it is how a promise gets made and not kept. The
           tick still marks the customer as one who NEEDS a specific time, which
           is a different fact and is still asked for. */
        if (body.time_window) body.time_commitment = body.time_window;

        /* NAMED, NOT REFUSED IN THE ABSTRACT. The draft is kept either way —
           nothing typed is ever thrown away for being incomplete. */
        var missing = missingRequired(body);
        if (missing.length) {
          /* ONE PLACE, AT THE FIELD (5.0H.55, Parts 2 and 4). The old version
             printed the whole list in a panel at the bottom AND again under the
             button — the same sentence twice on a phone, neither of them next
             to the box that was actually empty. */
          markMissing(missing);
          var e = new Error('Needs ' + missing.length + ' more.');
          e.handled = true;      /* the sheet adds nothing; see openSheet */
          return Promise.reject(e);
        }
        markMissing([]);
        if (state.online === false) return Promise.reject(new Error('OFFLINE — the order was NOT sent. It is kept as a draft.'));
        return api('/operator/orders', { method: 'POST', body: body })
          .catch(function (err) {
            if (markServerField(err, 'n_from', 'n_to')) { err.handled = true; }
            throw err;
          })
          .then(function (res) {
          var farNew = res.distance && res.distance.needs_decision && res.distance.says;
          toast(res.decision === 'DUPLICATE'
            ? 'Detected as a duplicate and attached to the existing order'
            : 'Order created' + (farNew ? '. ' + res.distance.says : ''));
          saveDraft(null);
          loadOrders();
        });
      }
    });

    /* The package lines for a brand-new order, restored from the draft if one
       was left behind. */
    var newEditor = LineEditor(document.getElementById('n_lines'), draft.n_items, {
      service: function () { return val('n_service'); },
      requirePackage: true
    });
    var srvNode = document.getElementById('n_service');
    if (srvNode) srvNode.addEventListener('change', function () { newEditor.reprice(); });

    /* Keep what is typed, so a reload does not lose it. */
    var DRAFT_FIELDS = ['n_name', 'n_phone', 'n_address', 'n_service', 'n_requested',
                        'n_from', 'n_to', 'n_place', 'n_pay', 'n_email', 'n_notes'];
    var saveNow = function () {
      var d = {};
      DRAFT_FIELDS.forEach(function (k) { var e = document.getElementById(k); if (e) d[k] = e.value; });
      var ht = document.getElementById('n_hardtime');
      if (ht) d.n_hardtime = !!ht.checked;
      /* The package lines are part of the draft too — a half-typed mixed order
         that vanished on reload would be worse than no draft at all. */
      d.n_items = newEditor.items();
      saveDraft(d);
    };
    var ht0 = document.getElementById('n_hardtime');
    if (ht0) ht0.addEventListener('change', saveNow);
    DRAFT_FIELDS.forEach(function (id) {
      var node = document.getElementById(id);
      if (!node) return;
      node.addEventListener('input', saveNow);
      node.addEventListener('change', saveNow);
    });
    var linesNode = document.getElementById('n_lines');
    if (linesNode) {
      linesNode.addEventListener('input', saveNow);
      linesNode.addEventListener('change', saveNow);
      linesNode.addEventListener('click', function () { setTimeout(saveNow, 0); });
    }
  }

  function renderRoutes() {
    /* ONE OPERATOR WORKSPACE (5.0H.81D).

       This screen used to be seventeen cards and nine red buttons: a roster of
       every driver first, then a Saturday card, the orders on the day, the money,
       a map, the day driver by driver, every order again, the recommended plan,
       and the day-before texts — the same Saturday drawn four different ways,
       11.8 phone screens tall at production size. A person opening it had to
       find the decision.

       Now it is three regions and one next action: who is available, HSF's plan,
       and what needs attention — only when something does. The route itself is
       a separate, focused REVIEW. Money lives on MONEY, every order on ORDERS,
       the texts on TODAY after the route is sent. Nothing HSF knows was lost;
       it moved to where it is used. */
    if (state.stageIntent === 'REVIEW_SEND') { state.stageIntent = null; state.dayView = 'review'; }
    if (state.dayView === 'review') return renderReview();
    var intent = state.stageIntent;
    state.stageIntent = null;
    if (intent === 'WHOS_DRIVING') state.pendingIntent = 'WHOS_DRIVING';

    el('main').innerHTML =
      /* THE DAY'S HEAD IS THREE ROWS (owner-review-train-3, owner 2026-10-08: "the refresh button sits against
         the date bubble"): back and the quiet Refresh at the two corners, then the day in words, then the date
         on a line of its own. Nothing sits against the date. */
      '<div class="dayhead">' +
        /* The back link is still here (and still goes to TODAY); the header's Back button is the one that is shown. */
        '<button type="button" class="btn btn--quiet btn--sm backlink" data-act="go-today">' +
          '← Today</button>' +
        '<div class="dayhead-top">' +
          '<h1 class="dayhead-title" id="dayTitle">' + esc(satDateWords(state.routeDate)) + '</h1>' +
          /* 5.0H.85: the day changes itself (after every save, when the app comes back into view, when the
             phone reconnects). Refresh is the fallback, so it is a quiet link in the corner. */
          '<button type="button" class="dayhead-refresh" id="reload"><span aria-hidden="true">\u21bb</span> Refresh</button>' +
        '</div>' +
        '<div class="dayhead-tools">' +
          '<label class="dayhead-date"><span class="sr">Delivery day</span>' +
            '<input type="date" id="routeDate" value="' + esc(state.routeDate) + '"></label>' +
          /* ops-lane-1: on the day itself, what the drivers are doing is one tap from the day. */
          (state.routeDate === HSFBusinessDate.today()
            ? '<button type="button" class="btn btn--quiet btn--sm" data-act="go-now" data-date="' +
                esc(state.routeDate) + '">SEE WHAT\u2019S GOING ON NOW</button>' : '') +
        '</div>' +
      '</div>' +
      '<section class="card wsp wsp--avail" id="availRegion" aria-labelledby="availH">' +
        '<h2 class="wsp-h" id="availH">Who’s available?</h2>' +
        '<div id="wsAvail"><p class="empty">Loading the drivers…</p></div></section>' +
      '<section class="card wsp wsp--plan" id="planRegion" aria-labelledby="planH">' +
        '<h2 class="wsp-h" id="planH">HSF’s plan</h2>' +
        '<div id="wsPlan"><p class="empty">Working out the day…</p></div></section>' +
      '<section class="card wsp wsp--attn" id="attnRegion" hidden aria-labelledby="attnH">' +
        '<h2 class="wsp-h" id="attnH">Needs attention</h2>' +
        '<div id="wsAttn"></div></section>';

    el('routeDate').addEventListener('change', function (e) {
      setRouteDate(e.target.value, 'the date field');
    });
    el('reload').addEventListener('click', function () {
      setRouteDate(state.routeDate, 'Refresh', true);
    });
    paintDayHeadings();
    paintDay();
    refreshDay('the day screen opened');
  }

  /* =========================================================================
     THE DAY, AS ONE MODEL (5.0H.81D)

     Every region on the workspace and every line of the review is drawn from
     `dayModel()`, which reads exactly two server answers: the canonical plan
     envelope and the assignment board's roster. It lays the plan out; it never
     computes it — no packing, no reload guessing, no adding up minutes. The four
     separate renderings of one Saturday existed because four painters each read
     the day their own way.
     ========================================================================= */
  function wsN(n, one, many) {
    var k = Number(n) || 0;
    return k + ' ' + (k === 1 ? one : many);
  }

  function wsFirst(name) {
    return String(name || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0] || 'The driver';
  }

  /* "17:45" -> "5:45 PM". Availability is stored as a 24-hour time. */
  function wsClock(hhmm) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
    if (!m) return String(hhmm || '');
    var h = Number(m[1]);
    return (h % 12 === 0 ? 12 : h % 12) + ':' + m[2] + ' ' + (h >= 12 ? 'PM' : 'AM');
  }

  function wsRows(elig, key) {
    return (elig && elig.categories && elig.categories[key]) || [];
  }

  function wsDriver(d, raw) {
    var atRisk = 0, promised = 0, events = [];
    (d.segments || []).forEach(function (seg) {
      events.push({
        kind: 'LOAD', load_number: seg.load_number, load_of: seg.load_of,
        is_reload: !!seg.is_reload, at_barn: seg.at_home_base !== false,
        place: seg.location || 'THE BARN', leaves: seg.leaves || null,
        line: seg.reload_line || null, owner_brings_wood: !!seg.owner_brings_wood,
        /* COUNT / NO COUNT is a property of a load (5.0H.81F): what the engine
           derived for this departure, or null for a day with no barn events. */
        count: seg.count === 'COUNT' || seg.count === 'NO_COUNT'
          ? { count: seg.count, target: seg.count_target_pieces == null ? null : Number(seg.count_target_pieces),
              why: seg.count_why || null }
          : null
      });
      (seg.stops || []).forEach(function (st) {
        var r = raw[st.order_id] || {};
        if (st.time_commitment) promised++;
        if (st.keeps_promise === false) atRisk++;
        events.push({
          kind: 'STOP', order_id: st.order_id, seq: st.stop_sequence,
          name: st.customer_name || 'Customer',
          wood: r.physical_label || st.package_label || '',
          promise: st.time_commitment ? promiseWords(st.time_commitment) : null,
          keeps: st.keeps_promise, window: st.expected_window || null,
          amount: st.amount_due_cents, load: seg.load_number
        });
      });
    });
    events.push({ kind: 'FINISH', at: d.route_end || null });
    return {
      id: d.driver_id, name: d.driver_name || 'Driver', first: wsFirst(d.driver_name),
      deliveries: d.deliveries, loads: d.loads, reloads: d.reloads,
      start: d.route_start, finish: d.route_end, atRisk: atRisk, promised: promised,
      events: events,
      stops: events.filter(function (e) { return e.kind === 'STOP'; })
    };
  }

  function dayModel() {
    var env = state.planEnvelope, board = state.board;
    var m = {
      date: state.routeDate, env: env || null, board: board || null,
      planLoaded: !!env && state.planDate === state.routeDate,
      boardLoaded: !!board && state.boardDate === state.routeDate
    };
    var roster = (m.boardLoaded && board.drivers) || [];
    m.yes = roster.filter(function (d) { return d.availability === 'YES'; });
    m.no = roster.filter(function (d) { return d.availability === 'NO'; });
    /* "WAITING" MEANS SOMEBODY ASKED (loop 1). The first screenshots said
       "26 waiting" about drivers nobody had asked. */
    m.waiting = roster.filter(function (d) { return d.availability === 'PENDING'; });
    m.notAsked = roster.filter(function (d) {
      return d.availability !== 'YES' && d.availability !== 'NO' && d.availability !== 'PENDING'; });
    m.needTruck = m.yes.filter(function (d) { return d.needs_truck_choice; });

    var pl = m.planLoaded ? env.plan : null;
    var rv = pl && pl.route_view;
    var raw = {};
    ((pl && pl.assignments) || []).forEach(function (a) {
      (a.stops || []).forEach(function (st) { raw[st.order_id] = st; });
    });
    m.plan = pl || null;
    m.sent = !!(m.planLoaded && env.source === 'COMMITTED');
    /* A COMMIT THE SERVER CONFIRMED IS SENT, even if the read after it failed (Q3 S1): never
       success, then a READY TO SEND that suggests it did not happen. Cleared by the next good read. */
    m.sentResult = !m.sent && state.sentResult && state.sentResult.date === m.date ? state.sentResult.result : null;
    if (m.sentResult) m.sent = true;
    m.hasPlan = !!(rv && rv.drivers && rv.drivers.length);
    m.drivers = m.hasPlan ? rv.drivers.map(function (d) { return wsDriver(d, raw); }) : [];
    m.deliveries = m.drivers.reduce(function (n, d) { return n + d.deliveries; }, 0);
    m.atRisk = m.drivers.reduce(function (n, d) { return n + d.atRisk; }, 0);
    m.promised = m.drivers.reduce(function (n, d) { return n + d.promised; }, 0);
    m.unassigned = (pl && pl.unassigned) || [];
    var rp = (pl && pl.route_pins) || {};
    m.decided = (rp.applied || []).length > 0;
    m.refused = rp.refused || null;
    m.versusHsf = rp.cost || null;
    var elig = m.planLoaded ? env.eligibility : null;
    m.elig = elig;
    m.readyOrders = wsRows(elig, 'READY_FOR_THIS_DATE').concat(wsRows(elig, 'ALREADY_ON_THIS_DATE'));
    m.nothingBooked = m.planLoaded && !m.hasPlan && !m.unassigned.length && !m.readyOrders.length;
    m.repair = m.planLoaded && env.repair && env.repair.needed ? env.repair : null;
    m.repairSummary = m.planLoaded ? (env.repair_summary || null) : null;
    /* THE SEND, AS THE SERVER KNOWS IT (Q3). `send_check` is the approval's own validator run on
       this plan; `send_outcome` is SENT / NOT_SENT / BLOCKED / READY; `plan_ledger` is the plan's
       number and when it was worked out. The screen draws these and decides none of them. */
    m.check = m.planLoaded && !m.sent ? (env.send_check || null) : null;
    m.outcome = m.planLoaded ? (env.send_outcome || null) : null;
    m.ledger = m.planLoaded ? (env.plan_ledger || null) : null;
    m.attention = wsAttention(m);
    m.primary = wsPrimary(m);
    m.blockers = sendBlockersOf(m);
    return m;
  }

  /* EXCEPTIONS EARN ATTENTION; NORMAL ORDERS DISAPPEAR INTO THE PLAN. */
  function wsAttention(m) {
    var out = [];
    if (!m.planLoaded) return out;
    var noDriverYet = m.boardLoaded && !m.yes.length;
    ((m.elig && m.elig.day_blockers) || []).forEach(function (b) {
      var truck = b.kind === 'DRIVER_HAS_NO_TRUCK' || b.kind === 'TRUCK_CAPACITY_UNKNOWN';
      /* "Nobody has said yes" is the availability region's sentence already. */
      if (noDriverYet && !truck) return;
      out.push({ key: 'blk-' + (b.kind || '') + '-' + (b.driver_id || ''),
        title: b.what || 'Something is stopping this day', says: b.action || b.why || '',
        act: truck && b.driver_id ? 'fix-truck' : null, id: b.driver_id || null,
        label: b.kind === 'DRIVER_HAS_NO_TRUCK' ? 'ADD THE TRUCK' : 'RECORD TRUCK SIZE',
        /* 5.0H.81E: no "ABOUT N JUNIORS" guess here. Capacity comes from the
           model and field evidence; the fix is to record the truck bed. */
        /* A BLOCKER ONLY WHEN IT BLOCKS (loop 1). A second driver with no truck
           on file stopped a day the first driver already covers, and took the
           primary action from REVIEW PLAN. Worth knowing; not a reason Lyle
           cannot send. */
        block: !m.hasPlan || m.unassigned.length > 0 });
    });
    m.needTruck.forEach(function (d) {
      out.push({ key: 'trk-' + d.driver_id, title: wsFirst(d.driver_name) + ' has more than one truck',
        says: 'Pick which one is coming. Until then he gets no deliveries.',
        act: 'open-availability', id: null, label: 'PICK THE TRUCK',
        block: !m.hasPlan || m.unassigned.length > 0 });
    });
    /* BIGGEST FIRST, IN HSF'S OWN WORDS (migration finding). The plan carries a
       list of reasons and the revenue each unplaced delivery is worth; the item
       read neither, so every one said the same generic sentence in no order. */
    m.unassigned.slice().sort(function (a, b) {
      return (Number(b.revenue_cents) || 0) - (Number(a.revenue_cents) || 0);
    }).forEach(function (u) {
      var why = (u.reasons || [])[0];
      out.push({ key: 'un-' + u.order_id, title: (u.customer_name || 'A delivery') + ' has no driver',
        says: (why && (why.what || why.says || (typeof why === 'string' ? why : ''))) ||
          'Nobody who said yes can take this delivery.',
        act: 'order-edit', id: u.order_id, label: 'OPEN ORDER', block: true });
    });
    var oc = m.plan && m.plan.over_capacity;
    if (oc && oc.over_capacity) {
      out.push({ key: 'overcap', title: 'More deliveries than the drivers can carry',
        says: oc.headline || '', act: 'defer-move', id: null,
        ids: (oc.deferred || []).map(function (x) { return x.order_id; }).join(','),
        label: 'MOVE ' + (oc.deferred || []).length + ' TO THE NEXT DELIVERY DAY', block: true });
    }
    /* ONLY WHAT IS ABOUT THIS DAY (loop 1). The eligibility bucket holds every
       active order whose date is not this one — the whole order book — and the
       first screenshots showed another month's orders asking to be moved onto
       this Saturday. An order belongs here only when the customer asked for
       THIS day and it is planned somewhere else. The rest live on ORDERS. */
    wsRows(m.elig, 'ON_ANOTHER_DATE').filter(function (o) {
      return o.requested_date === m.date && o.effective_date !== m.date;
    }).forEach(function (o) {
      out.push({ key: 'od-' + o.order_id,
        title: (o.customer_name || 'An order') + ' is dated for ' + (o.other_date || 'another day'),
        says: (o.items_summary ? String(o.items_summary).replace(/x(\d+)/g, ' \u00d7 $1').replace(/@/g, ', ') + '. ' : '') +
          'Move it to this day if that is what was agreed.',
        act: 'order-move', id: o.order_id, label: 'MOVE TO THIS DAY', block: false });
    });
    /* THE SAME RULE FOR THE REST (gate round 1). These buckets are business-wide
       too: a Saturday in November showed five source reviews from other months
       and a region that should have been hidden. Only this day's own orders earn
       attention here; undated ones live on ORDERS under date needed. */
    ['MISSING_ADDRESS', 'NEEDS_SOURCE_REVIEW'].forEach(function (k) {
      wsRows(m.elig, k).filter(function (o) {
        return (o.effective_date || o.requested_date) === m.date;
      }).forEach(function (o) {
        out.push({ key: k + '-' + o.order_id, title: o.customer_name || 'An order',
          says: o.action || (CATEGORY_COPY[k] && CATEGORY_COPY[k].says) || '',
          act: 'order-edit', id: o.order_id, label: 'OPEN ORDER', block: false });
      });
    });
    /* REFERRALS (owner, 10/8): "Referrals will ALWAYS go to the kids that get them." A referred customer
       whose referrer is not driving this day (or whose pin would break it) BLOCKS APPROVE & SEND until he is
       driving or the owner records "deliver without him this time", with a reason. Never silently planned
       with somebody else. */
    ((m.plan && m.plan.route_pins && m.plan.route_pins.referral_notes) || []).forEach(function (n) {
      var first = wsFirst(n.driver_name || 'him');
      if (n.blocks === false) {
        out.push({ key: 'ref-' + n.order_id, title: n.says || 'Delivering without the referrer this time', says: '',
          act: 'ref-clear', id: n.order_id, label: 'PUT ' + String(first).toUpperCase() + ' BACK ON IT',
          block: false, ord: n.order_id });
        return;
      }
      out.push({ key: 'ref-' + n.order_id, title: String(n.says || 'A referred customer needs a decision').replace(/\.$/, ''),
        says: 'Ask ' + first + ', or choose to deliver without ' + first + ' this time.',
        act: 'ref-override', id: n.order_id, label: 'DELIVER WITHOUT ' + String(first).toUpperCase(),
        block: true, ord: n.order_id });
    });
    if (m.refused && !m.sent) {
      out.push({ key: 'refused', title: 'Your change could not be kept',
        says: (m.refused.says || '') + ' HSF is showing its own plan.',
        act: 'pin-reset', id: null, label: 'CLEAR MY CHANGES', block: false });
    }
    return out;
  }

  /* ONE PRIMARY ACTION PER STATE. Every button on the workspace asks this
     function whether it is the one; exactly one can be. */
  function wsPrimary(m) {
    if (!m.planLoaded || !m.boardLoaded || m.nothingBooked) return null;
    if (m.sent) return m.repair ? { act: 'plan-repair', key: 'repair', label: 'REVIEW REPAIR' } : null;
    if (!m.yes.length) return { act: 'open-availability', key: 'avail', label: 'UPDATE AVAILABILITY' };
    for (var i = 0; i < m.attention.length; i++) {
      var a = m.attention[i];
      if (a.block && a.act) return { act: a.act, key: a.key, label: a.label, id: a.id, ids: a.ids };
    }
    if (m.hasPlan) return { act: 'open-review', key: 'review', label: 'REVIEW PLAN' };
    return null;
  }

  function wsBtn(item, primary, quietCls) {
    var isPrimary = !!primary && primary.key === item.key;
    return '<button type="button" class="btn ' +
      (isPrimary ? 'btn--primary btn--big' : (quietCls || 'btn--quiet btn--sm')) + '" ' +
      'data-act="' + esc(item.act) + '"' +
      (item.id ? ' data-id="' + esc(item.id) + '"' : '') +
      (item.ids ? ' data-ids="' + esc(item.ids) + '"' : '') +
      (isPrimary ? ' data-primary="1"' : '') + '>' + esc(item.label) + '</button>';
  }

  /* =========================================================================
     THE SEND (Q3, approve-send-truth-1, 5.0H.107)

     One answer to "can this day go out", drawn from the server: the same validator the approval runs
     (send_check), with the one FIX beside each blocker that opens the screen that fixes it. While an
     approval's refusal is newer than the plan on screen, its blockers are shown until the plan is
     read again; after that the server's answer is the only one, so a fixed refusal never comes back.
     ========================================================================= */
  function sendBlockersOf(m) {
    if (!m.planLoaded || m.sent) return [];
    var r = state.sendRefusal;
    if (r && r.date === m.date && r.blockers && r.blockers.length) return r.blockers;
    if (m.check) return m.check.blockers || [];
    /* A server that did not answer with a check: the workspace's own blocking items, as before. */
    return (m.attention || []).filter(function (a) { return a.block; }).map(function (a) {
      return { code: 'ATTENTION', what: a.title + (a.says ? '. ' + a.says : ''), who: 'You',
        fix: a.act ? { label: a.label, act: a.act, id: a.id || null, ids: a.ids || null } : null };
    });
  }
  function thingsWord(n) { return n === 1 ? '1 THING TO FIX' : n + ' THINGS TO FIX'; }
  /* "2026-10-03T01:43:00Z" -> "9:43 PM", with the day when it was not today. */
  function sentClock(iso) {
    if (!iso) return '';
    var t = wsClock(HSFBusinessDate.clock(iso));
    var day = HSFBusinessDate.today(iso);
    return day === HSFBusinessDate.today() ? t : t + ' on ' + satDateWords(day);
  }
  function namesWords(list) {
    var xs = (list || []).filter(Boolean);
    if (xs.length <= 1) return xs.join('');
    return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
  }
  /* SENT, with the version, the time and the drivers (S1). One sentence, the same everywhere. */
  function sentWords(m) {
    var o = (m.outcome && m.outcome.state === 'SENT') ? m.outcome : null;
    var lc = m.sentResult ? { plan_version: m.sentResult.plan_version, sent_at: m.sentResult.sent_at,
      drivers: (m.sentResult.drivers || []).map(function (d) { return d.driver_name; }) } : ((m.env && m.env.last_commit) || {});
    if (m.sentResult) o = null;
    var v = (o && o.plan_version) || lc.plan_version || '';
    var at = (o && o.sent_at) || lc.sent_at || lc.created_at || null;
    var who = (o && o.drivers) || lc.drivers || [];
    return { head: 'Sent — the drivers have version ' + v + '.',
      line: (at ? 'Sent at ' + sentClock(at) : 'Sent') + (who.length ? ' to ' + namesWords(who.map(wsFirst)) : '') + '.' };
  }
  function fixBtn(b, primary) {
    var f = b && b.fix;
    if (!f || !f.act) return '';
    return '<button type="button" class="btn ' + (primary ? 'btn--primary btn--big' : 'btn--quiet btn--sm') +
      ' sendfix-btn" data-act="' + esc(f.act) + '" data-send-fix="' + esc(b.code || '') + '"' +
      (f.id ? ' data-id="' + esc(f.id) + '"' : '') + (f.ids ? ' data-ids="' + esc(f.ids) + '"' : '') +
      (primary ? ' data-primary="1"' : '') + '>' + esc(f.label) + '</button>';
  }
  function blockerHtml(b, i, primary) {
    return '<li class="sendfix" data-send-blocker="' + esc(b.code || '') + '">' +
      '<p class="sendfix-what">' + esc(b.what || '') + '</p>' +
      (b.who ? '<p class="sendfix-who">Who: ' + esc(b.who) + '</p>' : '') +
      fixBtn(b, primary) + '</li>';
  }
  /* THE PLAN'S NUMBER AND THE LAST SAVE AND REPLAN (S5), in one quiet line. */
  function ledgerHtml(m) {
    if (state.replanning && state.replanning.date === m.date) {
      return '<p class="replan-line replan-line--busy" role="status" data-replan="BUSY">Replanning…</p>';
    }
    var l = m.ledger;
    if (!l || !l.number) return '';
    var r = l.last_replan;
    var said = r
      ? (r.changed
          ? 'Replanned at ' + sentClock(r.at) + ' · plan ' + r.plan_number
          : 'No change to the plan · checked ' + sentClock(r.at) + ' · plan ' + r.plan_number)
      : 'Plan ' + l.number + ' · worked out ' + sentClock(l.worked_out_at);
    var from = m.env && m.env.crew && m.env.crew.intent && m.env.crew.intent.starts_from;
    return '<p class="replan-line" role="status" data-replan="' + (r ? (r.changed ? 'CHANGED' : 'NO_CHANGE') : 'PLAN') + '">' +
      esc(said) + (from ? ' · <span data-plan-from>planned from ' + esc(wsClock(from)) + '</span>' : '') + '</p>';
  }

  function wsSeen(date, write) {
    var key = 'hsf.op.seen.' + date;
    try {
      if (write) { localStorage.setItem(key, JSON.stringify(write)); return write; }
      return JSON.parse(localStorage.getItem(key) || 'null');
    } catch (e) { return null; }
  }

  function paintDay() {
    if (state.screen !== 'routes' && state.screen !== 'saturday') return;
    if (state.dayView === 'review') { if (el('reviewRoutes')) paintReview(); return; }
    if (!el('wsPlan')) return;
    var m = dayModel();
    paintAvailRegion(m);
    paintPlanRegion(m);
    paintAttnRegion(m);
  }

  function paintAvailRegion(m) {
    var host = el('wsAvail');
    if (!host) return;
    if (!m.boardLoaded) { host.innerHTML = '<p class="empty">Loading the drivers…</p>'; return; }
    /* A CLEAN LIST (owner-review-train-3): the name, the answer, the hours. */
    var yes = m.yes.map(function (d) {
      var from = d.available_from ? wsClock(d.available_from) : '';
      var until = d.available_until ? wsClock(d.available_until) : '';
      var hours = from && until ? from + (d.until_is_hard ? ', done by ' : ' until ') + until
        : (until ? (d.until_is_hard ? 'done by ' : 'until ') + until
        : (from ? 'from ' + from : 'hours not given'));
      return '<li class="avl-yes"><strong class="avl-name">' + esc(d.driver_name || 'Driver') + '</strong>' +
        '<span class="avl-status ans-label ans-yes">YES</span>' +
        '<span class="avl-until">' + esc(hours) + '</span>' +
        (d.needs_truck_choice ? '<span class="pill pill--warn avl-truck">pick a truck</span>' : '') + '</li>';
    }).join('');
    /* THE FIRST WAVE, FIRST (5.0H.85). Who Lyle asks first; outreach order, never
       an assignment. Only shown when the roster has one. */
    var wave = ((m.board && m.board.drivers) || []).filter(function (d) { return d.preferred_group; });
    var waveYes = wave.filter(function (d) { return d.availability === 'YES'; }).length;
    var waveOpen = wave.filter(function (d) { return d.availability !== 'YES' && d.availability !== 'NO'; }).length;
    var waveLine = wave.length
      ? '<p class="avl-wave">First wave: ' + waveYes + ' of ' + wave.length + ' said yes' +
          (waveOpen ? ' · ' + waveOpen + ' still to answer' : '') + '</p>'
      : '';
    host.innerHTML = waveLine +
      (yes ? '<ul class="avl-list">' + yes + '</ul>' : '<p class="avl-none">Nobody has said yes yet.</p>') +
      '<p class="avl-counts">' + m.yes.length + ' yes · ' + m.no.length + ' no' +
        (m.waiting.length ? ' · ' + m.waiting.length + ' waiting for a reply' : '') +
        (m.notAsked.length ? ' · ' + m.notAsked.length + ' not asked' : '') + '</p>' +
      wsBtn({ act: 'open-availability', key: 'avail', label: 'UPDATE AVAILABILITY' }, m.primary);
  }

  function planErrorHtml() {
    var e = state.planError;
    return e && e.date === state.routeDate
      ? '<p class="err plan-err" role="alert">' + esc(e.message) +
          (state.planEnvelope && state.planDate === state.routeDate ? ' Showing the last plan HSF gave.' : '') + '</p>'
      : '';
  }

  /* THE OWNER'S CREW, ONE CONTROL (SAT-CREW, 2026-09-29).
   *
   * The cheapest plan uses the fewest drivers it needs, and a committed driver it did not need used to
   * vanish from the day. This says both numbers — MINIMUM NEEDED and OWNER SELECTED — and lets Lyle pick:
   * USE ALL COMMITTED, the cheapest crew, or each committed driver in or out; and OWNER OUT BY, when his
   * barn work (the last load or reload, loading included) should be done. The projected time and every
   * load after it are shown with the reason. Saving re-plans; on a sent day the change waits for REVIEW
   * REPAIR. Nothing is sent from here. */
  function crewHtml(m) {
    var c = m.env && m.env.crew;
    if (!c || c.error || !(c.committed || []).length) return '';
    var intent = c.intent || {};
    var sel = c.owner_selected;
    var out = c.owner_out || {};
    /* THE TRUTH IN THE CLOSED LINE (operator-p0-operability-1). This read "OWNER SELECTED 4" while the
       plan used two, and the control is closed by default, so the owner saw his choice echoed back
       and never the outcome. The server's headline leads: USING ALL 4 COMMITTED, or USING 2 OF 4
       COMMITTED · 2 CANNOT BE USED, with each driver's reason shown open below. */
    var head = 'CREW · ' + (c.headline_short ? esc(c.headline_short) + ' · ' : '') +
      'MINIMUM NEEDED ' + esc(String(c.minimum_needed)) + ' · OWNER SELECTED ' +
      (sel === null || sel === undefined ? 'HSF DECIDES' : esc(String(sel)));
    var outLine = out.projected_at
      ? '<p class="crew-out' + (out.met === false ? ' crew-out--late' : '') + '" data-crew-projected>' +
          'Projected owner out: <strong>' + esc(out.projected_at) + '</strong>' +
          (out.by ? (out.met === false ? ' · after OWNER OUT BY ' + esc(out.by_at) : ' · meets OWNER OUT BY ' + esc(out.by_at)) : '') +
        '</p>'
      : '';
    var late = (out.late_loads || []).map(function (l) {
      return '<li>' + esc(l.says) + '</li>';
    }).join('');
    var mark = function (d) {
      if (d.excluded) return 'OUT';
      if ((intent.include || []).indexOf(d.driver_id) >= 0 || intent.mode === 'USE_ALL') return 'IN';
      return 'AUTO';
    };
    var idleOf = {};
    (c.idle || []).forEach(function (x) { idleOf[x.driver_id] = x; });
    var rows = (c.committed || []).map(function (d) {
      var v = mark(d), idle = idleOf[d.driver_id];
      var st = d.excluded ? 'left out' : (d.has_work ? 'has work'
        : (idle && idle.blocker ? 'cannot be used: ' + String(idle.reason || '').replace(/_/g, ' ')
          : (idle ? 'no work: ' + idle.reason.replace(/_/g, ' ').toLowerCase() : 'no work')));
      return '<li class="crew-row"><span class="crew-name">' + esc(d.name || 'Driver') +
          ' <span class="crew-state' + (!d.has_work && !d.excluded ? ' crew-state--idle' : '') + '">' + esc(st) + '</span></span>' +
        '<select class="crew-pick" data-crew-driver="' + esc(d.driver_id) + '" aria-label="' + esc((d.name || 'Driver') + ' on this day') + '">' +
          '<option value="AUTO"' + (v === 'AUTO' ? ' selected' : '') + '>HSF decides</option>' +
          '<option value="IN"' + (v === 'IN' ? ' selected' : '') + '>Include</option>' +
          '<option value="OUT"' + (v === 'OUT' ? ' selected' : '') + '>Leave out</option>' +
        '</select></li>';
    }).join('');
    var cmp = c.comparison && c.comparison.says ? '<p class="crew-says">' + esc(c.comparison.says) + '</p>' : '';
    var alt = c.alternative && c.alternative.says ? '<p class="crew-says">' + esc(c.alternative.says) + '</p>' : '';
    /* Who the plan cannot use, said before the buttons, not behind them. */
    var blockers = (c.idle || []).filter(function (x) { return x.blocker; })
      .map(function (x) { return '<li data-crew-blocker="' + esc(x.driver_id) + '">' + esc(x.says) + '</li>'; }).join('');
    /* The roster's uncommitted drivers, said once and short: a forty-name roster is not a list Lyle
       reads here, but the drivers who were ASKED and have not answered are the ones he may be waiting on. */
    var nc = c.not_committed_roster || [];
    var ncAsked = nc.filter(function (x) { return String(x.response || '') !== 'NOT_ASKED'; });
    var ncShow = (ncAsked.length ? ncAsked : nc).slice(0, 6);
    var notCommitted = nc.length
      ? '<p class="sub crew-notcommitted">Not committed for this day, so USE ALL COMMITTED does not plan them: ' +
          ncShow.map(function (x) {
            return esc(x.name || 'A driver') + ' (' + esc(String(x.response || 'NOT_ASKED').replace(/_/g, ' ').toLowerCase()) + ')';
          }).join(', ') + (nc.length > ncShow.length ? ' and ' + (nc.length - ncShow.length) + ' more not asked' : '') + '.</p>'
      : '';
    var warns = (c.idle || []).filter(function (x) { return !x.blocker; }).map(function (x) { return '<li>' + esc(x.says) + '</li>'; }).join('') +
      (c.all_done && c.all_done.met === false ? '<li>' + esc('ALL DELIVERIES DONE BY ' + c.all_done.by_at +
        ' is not met: the last delivery finishes about ' + c.all_done.projected_at + '.') + '</li>' : '');
    return '<details class="crew" id="crewCtl"' + (state.crewOpen ? ' open' : '') + '>' +
      '<summary data-act="crew-toggle">' + head + '</summary>' +
      '<div class="crew-body">' +
        (c.headline ? '<p class="crew-headline" data-crew-headline>' + esc(c.headline) + '</p>' : '') +
        (blockers ? '<ul class="crew-warn crew-blockers">' + blockers + '</ul>' : '') +
        outLine +
        (late ? '<ul class="crew-late">' + late + '</ul>' : '') +
        cmp + alt +
        '<div class="crew-modes">' +
          '<button type="button" class="btn btn--sm' + (intent.mode === 'USE_ALL' ? ' btn--on' : ' btn--quiet') + '" data-act="crew-mode" data-mode="USE_ALL">USE ALL COMMITTED</button>' +
          '<button type="button" class="btn btn--sm' + (intent.mode !== 'USE_ALL' ? ' btn--on' : ' btn--quiet') + '" data-act="crew-mode" data-mode="DEFAULT">CHEAPEST CREW</button>' +
        '</div>' +
        '<ul class="crew-list">' + rows + '</ul>' +
        notCommitted +
        '<label class="crew-fld"><span>OWNER OUT BY <em>(last load or reload done)</em></span>' +
          '<input type="time" data-crew-out value="' + esc(intent.owner_out_by || '') + '"></label>' +
        '<label class="crew-fld"><span>ALL DELIVERIES DONE BY <em>(optional)</em></span>' +
          '<input type="time" data-crew-done value="' + esc(intent.all_done_by || '') + '"></label>' +
        (warns ? '<ul class="crew-warn">' + warns + '</ul>' : '') +
        '<button type="button" class="btn btn--quiet crew-save" data-act="crew-save">SAVE &amp; RE-PLAN</button>' +
        '<p class="crew-note">' + (m.sent ? 'The day is sent: a change waits for REVIEW REPAIR.' : 'Nothing is sent from here.') + '</p>' +
      '</div></details>';
  }

  function crewPost(body) {
    var c = (state.planEnvelope && state.planEnvelope.crew) || {};
    var intent = c.intent || {};
    var date = state.routeDate;
    var full = {
      date: date,
      mode: body.mode !== undefined ? body.mode : (intent.mode || 'DEFAULT'),
      include: body.include !== undefined ? body.include : (intent.include || []),
      exclude: body.exclude !== undefined ? body.exclude : (intent.exclude || []),
      owner_out_by: body.owner_out_by !== undefined ? body.owner_out_by : (intent.owner_out_by || null),
      all_done_by: body.all_done_by !== undefined ? body.all_done_by : (intent.all_done_by || null),
      /* PLAN FROM NOW (Q3 S6) is kept by every later crew save; 'NOW' is resolved by the server clock. */
      starts_from: body.starts_from !== undefined ? body.starts_from : (intent.starts_from || null)
    };
    var sent = !!(state.planEnvelope && state.planEnvelope.source === 'COMMITTED');
    state.crewOpen = true;
    /* SAVE AND REPLAN VISIBLY REPLANS (Q3 S5): "Replanning…" in place, then the server's own answer —
       "Replanned at 9:41 AM · plan 12" or "No change to the plan" — which stays after a reload. One
       message, not a run of toasts. */
    if (!sent) { state.replanning = { date: date, at: Date.now() }; paintDay(); }
    return api('/operator/crew-intent', { method: 'POST', body: full }).then(function () {
      if (sent) toast('Saved. The change waits for you in REVIEW REPAIR.');
      return loadPlan();
    }).then(function () {
      state.replanning = null;
      paintDay();
    }).catch(function (err) {
      state.replanning = null;
      paintDay();
      toast(err.message);
    });
  }

  function paintPlanRegion(m) {
    var host = el('wsPlan'), h = el('planH');
    if (!host) return;
    if (!m.planLoaded && state.planError && state.planError.date === state.routeDate) {
      host.innerHTML = planErrorHtml();
      return;
    }
    if (!m.planLoaded) { host.innerHTML = '<p class="empty">Working out the day…</p>'; return; }
    if (h) h.textContent = m.sent ? 'Sent to the drivers' : (m.decided ? 'Your plan' : 'HSF’s plan');
    if (m.nothingBooked) { host.innerHTML = '<p class="plan-big">No deliveries on this day.</p>'; return; }
    if (!m.hasPlan) {
      var booked = m.readyOrders.length + m.unassigned.length;
      host.innerHTML = !m.boardLoaded || m.yes.length
        ? '<p class="plan-big">' + (m.needTruck.length ? 'WAITING ON A TRUCK' : 'NO PLAN YET') + '</p>' +
          '<p class="sub">' + esc((m.env && m.env.reason) || '') + '</p>'
        : '<p class="plan-big">NEED A DRIVER</p>' +
          '<p class="sub">' + esc(wsN(booked, 'delivery', 'deliveries')) +
            ' booked.</p>';
      return;
    }
    var rows = m.drivers.map(function (d) {
      return '<div class="plan-driver">' +
        '<div class="plan-driver-name">' + esc(d.name) + '</div>' +
        '<div class="plan-driver-facts">' + esc(wsN(d.deliveries, 'delivery', 'deliveries')) +
          ' · ' + esc(wsN(d.loads, 'load', 'loads')) +
          (d.reloads ? ' · ' + esc(wsN(d.reloads, 'reload', 'reloads')) : '') + '</div>' +
        (d.finish ? '<div class="plan-driver-done">Done about ' + esc(d.finish) + '</div>' : '') +
      '</div>';
    }).join('');
    /* NEVER "ALL GOOD" WHEN THE SEND WOULD BE REFUSED (Q3 S4, owner 10/3 item 8). A promise the
       send's validator says this plan breaks is at risk here too, whatever the route view thought. */
    var promiseBlocks = (m.blockers || []).filter(function (b) { return /^TIME_COMMITMENT/.test(String(b.code || '')); }).length;
    var atRiskAll = Math.max(m.atRisk, promiseBlocks);
    var promises = !m.promised && !promiseBlocks ? ''
      : (atRiskAll
          ? '<p class="plan-promise plan-promise--bad">' +
              esc(wsN(atRiskAll, 'customer promise', 'customer promises')) + ' at risk</p>'
          : (m.sent || !(m.blockers || []).length ? '<p class="plan-promise">Customer promises: all good</p>' : ''));
    /* WHERE THE SEND STANDS (Q3 S1/S4), one line, the same answer the review's bar gives. */
    var sendState = '';
    if (!m.sent && m.hasPlan) {
      var nb = (m.blockers || []).length;
      var ns = (m.outcome && m.outcome.state === 'NOT_SENT');
      sendState = nb
        ? '<p class="send-state send-state--blocked" data-send-state="' + (ns ? 'NOT_SENT' : 'BLOCKED') + '"><strong>' +
            (ns ? 'NOT SENT · ' : '') + esc(thingsWord(nb)) + '</strong> · ' + esc(m.blockers[0].what || '') + '</p>'
        : '<p class="send-state send-state--ready" data-send-state="READY">READY TO SEND</p>';
    }

    if (m.sent) {
      var lc = (m.env && m.env.last_commit) || {};
      var sum = m.repairSummary || {};
      var news = [];
      if ((sum.placed || []).length) news.push(wsN(sum.placed.length, 'new delivery', 'new deliveries'));
      if (sum.cancelled_count) news.push(wsN(sum.cancelled_count, 'cancellation', 'cancellations'));
      var reasons = ((m.repair && m.repair.reasons) || []).slice(0, 2).map(function (r) { return r.what; });
      var swp = sentWords(m);
      host.innerHTML = planErrorHtml() + rows + promises + crewHtml(m) +
        '<p class="plan-sent" data-send-state="SENT">The drivers have version ' + esc(lc.plan_version || (m.sentResult && m.sentResult.plan_version) || '') + '. ' +
          '<span class="plan-sent-when">' + esc(swp.line) + '</span></p>' +
        (m.repair
          ? '<div class="plan-new"><strong>SATURDAY CHANGED' + (news.length ? ' · ' + esc(news.join(' · ')) : '') +
              '</strong><br>' + esc(reasons.join(' ')) +
              ' HSF has the change worked out. Nothing moves until you send it.</div>' +
            wsBtn({ act: 'plan-repair', key: 'repair', label: 'REVIEW REPAIR' }, m.primary)
          : '') +
        wsBtn({ act: 'open-review', key: 'view', label: 'VIEW ROUTE' }, m.primary) +
        /* THE DAY'S TEXTS (day-packet-1): one draft per driver and Lyle's day, from the routes as
           sent. Drafts only; HSF sends nothing. */
        '<button type="button" class="btn btn--quiet btn--sm" data-act="day-packet" data-date="' + esc(m.date) + '">DRIVER &amp; LYLE TEXTS</button>' +
        /* THE FALLBACK, WHERE IT IS NEEDED (5.0H.85): the moment the day is sent is
           the moment the paper copy exists. One quiet tap, not a hunt through MORE. */
        '<button type="button" class="btn btn--quiet btn--sm" data-act="more-open" data-id="packet" ' +
          'data-date="' + esc(m.date) + '">PRINT SATURDAY</button>';
      return;
    }

    /* A DELIVERY THAT ARRIVED SINCE LYLE LAST REVIEWED THIS DAY. The plan has
       already folded it in — it is recomputed on every read — so this is news,
       not a second plan to reconcile. */
    var seen = wsSeen(m.date);
    var newer = seen && m.deliveries > seen.deliveries
      ? '<p class="plan-new"><strong>' +
          esc(wsN(m.deliveries - seen.deliveries, 'NEW DELIVERY', 'NEW DELIVERIES')) +
          '</strong> — HSF has fitted ' + (m.deliveries - seen.deliveries === 1 ? 'it' : 'them') +
          ' in' + (seen.finish && m.drivers[0] && m.drivers[0].finish && seen.finish !== m.drivers[0].finish
            ? '. Done about ' + esc(m.drivers[0].finish) + ' now, was ' + esc(seen.finish) : '') +
          '. Review before you send.</p>'
      : '';
    host.innerHTML = planErrorHtml() + newer + rows + promises + sendState + ledgerHtml(m) + crewHtml(m) +
      (m.decided
        ? '<p class="plan-mine">Includes your changes' +
            /* loop 2: "(No meaningful change … compared with HSF's plan)" read badly. */
            '.' + (m.versusHsf && m.versusHsf.says ? ' Compared with HSF’s plan: ' + esc(String(m.versusHsf.says).replace(/^./, function (c) { return c.toLowerCase(); })) : '') + '</p>'
        : '') +
      wsBtn({ act: 'open-review', key: 'review', label: 'REVIEW PLAN' }, m.primary);
  }

  /* SATURDAY IS OVER CAPACITY (5.0H.46), kept whole: it is a real decision
     about which customers wait, with the reason, the names, the close call and
     the promise that nothing is cancelled. It lives in Needs attention now. */
  function overCapacityHtml(rec, env, pl, isPrimary) {
    if (!rec || !rec.over_capacity) return '';
    var money = function (cents) {
      if (cents === null || cents === undefined) return '';
      return '$' + (cents / 100).toFixed(2);
    };
    /* THE NAME, FROM WHEREVER THE SCREEN ALREADY HAS IT. A screenshot once showed
       "A customer — $295.00" three times in this list while the same three
       people were named by the did-not-fit line further down the same screen.
       The eligible list is not the only place a name lives. */
    var names = {};
    var learn = function (o) {
      var id = o && (o.order_id || o.id);
      if (id && o.customer_name && !names[id]) names[id] = o.customer_name;
    };
    ((env && env.eligible) || []).forEach(learn);
    ((env && env.orders) || []).forEach(learn);
    ((pl && pl.unassigned) || []).forEach(learn);
    ((pl && pl.assignments) || []).forEach(function (a) { (a.stops || []).forEach(learn); });
    var nameOf = function (id) { return names[id] || 'A customer'; };

    var moving = (rec.deferred || []).map(function (d) {
      return '<li><strong>' + esc(nameOf(d.order_id)) + '</strong>' +
        (d.revenue_cents ? ' — ' + esc(money(d.revenue_cents)) : '') +
        (d.tier === 1 ? ' <span class="pill pill--warn">already promised</span>' : '') +
        '</li>';
    }).join('');

    var alts = '';
    if (rec.close_call && rec.alternatives.length) {
      /* Shown as a genuine choice, with the numbers side by side, because the
         difference is small enough that Harlan's knowledge of these people is
         worth more than the arithmetic. */
      alts = '<div class="oc-alts"><p class="sub">This one is close. The other option:</p><ul>' +
        rec.alternatives.map(function (a) {
          return '<li>Move ' + a.defers.map(function (d) {
            return esc(nameOf(d.order_id));
          }).join(' and ') +
          ' instead — same number of deliveries, ' + esc(money(a.revenue_served_cents)) +
          ' booked.</li>';
        }).join('') + '</ul></div>';
    }

    return '<section class="oc">' +
      '<h3 class="oc-head">Saturday is over capacity</h3>' +
      '<p class="oc-lede">' + esc(rec.headline) + '</p>' +
      '<p class="sub">Recommended to move:</p>' +
      '<ul class="oc-list">' + moving + '</ul>' +
      '<p class="sub"><strong>Why:</strong> ' + esc(rec.why) + '</p>' +
      effectHtml(rec.expected_effect) +
      alts +
      '<div class="oc-actions">' +
        /* ONE PRIMARY ACTION (5.0H.81D): the strongest button only when this is
           the day's blocking decision. */
        '<button type="button" class="btn ' + (isPrimary ? 'btn--primary btn--big' : 'btn--quiet btn--sm') +
          '" data-act="defer-move" ' + (isPrimary ? 'data-primary="1" ' : '') +
          'data-ids="' + esc((rec.deferred || []).map(function (d) { return d.order_id; }).join(',')) + '">' +
          'MOVE TO NEXT DELIVERY DAY</button>' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="defer-review">REVIEW</button>' +
      '</div>' +
      '<p class="sub sub--quiet">Nothing is cancelled and nobody is told anything ' +
        'until you say so.</p>' +
    '</section>';
  }

  function paintAttnRegion(m) {
    var region = el('attnRegion'), host = el('wsAttn');
    if (!region || !host) return;
    var items = m.attention;
    region.hidden = !items.length;
    if (!items.length) { host.innerHTML = ''; return; }
    host.innerHTML = items.slice(0, 5).map(function (a) {
      if (a.key === 'overcap') {
        return '<div class="attn-item">' + overCapacityHtml(m.plan.over_capacity, m.env, m.plan,
          !!m.primary && m.primary.key === 'overcap') + '</div>';
      }
      var ordId = a.ord || (a.act === 'order-edit' || a.act === 'order-move' ? a.id : null);
      return '<div class="attn-item">' +
        '<strong>' + esc(a.title) + '</strong>' +
        (ordId && referrals[ordId] ? '<p class="ref-line">' + refBadge(ordId) + '</p>' : '') +
        (a.says ? '<p class="sub">' + esc(a.says) + '</p>' : '') +
        (a.act ? wsBtn(a, m.primary) : '') +
      '</div>';
    }).join('') +
      (items.length > 5 ? '<p class="sub">and ' + (items.length - 5) + ' more on the Orders tab.</p>' : '');
  }

  /* =========================================================================
     REVIEW: THE ROUTE AS THE DAY HAPPENS (5.0H.81D)

     A dedicated screen, not a card among ten. BARN, LOAD 1, the stops, BARN,
     RELOAD, LOAD 2, the stops, FINISH — in the order a driver lives it, because
     the reload is a step on the route and not a footnote. EDIT ROUTE is one
     mode for the whole review: drag a stop by its handle, or use the arrows.
     Every edit is a decision the server plans with before it is stored, and the
     answer is its consequence — minutes, loads, promises — with an UNDO.
     ========================================================================= */
  function renderReview() {
    el('main').innerHTML =
      '<div class="rvhead">' +
        '<button type="button" class="btn btn--quiet btn--sm backlink" data-act="close-review">' +
          '← Back</button>' +
        '<h1 class="rvhead-title" id="reviewTitle">' + esc(satDateWords(state.routeDate)) + '</h1>' +
      '</div>' +
      '<div id="reviewEdit" aria-live="polite"></div>' +
      '<div id="reviewTools"></div>' +
      '<div id="sendPanel" hidden></div>' +
      '<section class="card" id="mapCard" hidden><h2 class="wsp-h" id="mapDayH">Map</h2>' +
        '<div id="mapBody"></div></section>' +
      '<div id="reviewRoutes"><p class="empty">Working out the day…</p></div>' +
      '<details class="det rvdetails" id="reviewDetails"><summary>Details</summary>' +
        '<div id="reviewDetailsBody"></div></details>' +
      '<div class="rvbar" id="reviewBar"></div>';
    paintReview();
    if (!state.planEnvelope || state.planDate !== state.routeDate) refreshDay('the review opened');
    else if (state.showMap) loadMap();
  }

  function paintReview() {
    var host = el('reviewRoutes');
    if (!host) return;
    var m = dayModel();
    paintEditBanner(m);
    paintReviewTools(m);
    if (!m.planLoaded) {
      host.innerHTML = '<p class="empty">Working out the day…</p>';
      if (el('reviewBar')) el('reviewBar').innerHTML = '';
      if (el('sendPanel')) { el('sendPanel').innerHTML = ''; el('sendPanel').hidden = true; }
      return;
    }
    /* THE REVIEW SAYS WHICH DAY IT IS ABOUT, EVERY TIME IT PAINTS. Opening it
       on a plan already loaded painted the routes without a stamp, so the
       screen's own date check could not vouch for it. */
    stampDate('#reviewRoutes', state.planDate);
    host.innerHTML = m.hasPlan
      ? m.drivers.map(function (d) { return routeHtml(d, m); }).join('')
      : '<div class="card"><p class="plan-big">No route to review.</p><p class="sub">' +
          esc((m.env && m.env.reason) || '') + '</p></div>';
    paintReviewDetails(m);
    paintSendPanel(m);
    paintReviewBar(m);
    wireStopDrag(m);
  }

  function routeHtml(d, m) {
    var editing = !!state.editRoute && !m.sent;
    /* The send's validator has the last word on a promise (Q3 S4): never "all good" beside a refusal. */
    var mineBad = (m.blockers || []).filter(function (b) {
      return /^TIME_COMMITMENT/.test(String(b.code || '')) && String(b.driver_id || '') === String(d.id); }).length;
    var risk = Math.max(d.atRisk, mineBad);
    var promise = !d.promised && !mineBad ? ''
      : (risk
          ? '<p class="rt-promise rt-promise--bad">' + esc(wsN(risk, 'promise', 'promises')) + ' at risk</p>'
          : ((m.blockers || []).length && !m.sent ? '' : '<p class="rt-promise">Customer promises: all good</p>'));
    var head = '<div class="rt-head">' +
      '<h2 class="rt-name">' + esc(d.name) + '</h2>' +
      '<p class="rt-facts">' + esc(wsN(d.deliveries, 'delivery', 'deliveries')) + ' · ' +
        esc(wsN(d.loads, 'load', 'loads')) + (d.finish ? ' · done about ' + esc(d.finish) : '') + '</p>' +
      promise + '</div>';
    var body = d.events.map(function (e) {
      if (e.kind === 'LOAD') {
        var where = e.at_barn ? 'BARN' : String(e.place || '').toUpperCase();
        return '<div class="ev ev--load' + (e.is_reload ? ' ev--reload' : '') + '" data-load="' + e.load_number + '">' +
          '<div class="ev-main"><span class="ev-title">' + esc(where) + ' · ' +
            (e.is_reload ? 'RELOAD · ' : '') + 'LOAD ' + e.load_number + '</span>' +
            '<span class="ev-sub">' + esc(e.is_reload ? (e.line || '') : (e.leaves ? 'Leaves ' + e.leaves : '')) +
              (e.owner_brings_wood ? ' · you bring this load' : '') + '</span></div>' +
          /* COUNT or NO COUNT (5.0H.81F). The main view says which; Details says
             why. Empty, and hidden while empty, for a day with no barn events. */
          '<span class="ev-count' + (e.count ? (e.count.count === 'COUNT' ? ' ev-count--count' : ' ev-count--no') : '') +
            '" data-count-slot="' + e.load_number + '">' +
            (!e.count ? '' : e.count.count === 'COUNT'
              ? 'COUNT' + (e.count.target ? ' ' + esc(String(e.count.target)) : '')
              : 'NO COUNT') + '</span>' +
        '</div>';
      }
      if (e.kind === 'FINISH') {
        return '<div class="ev ev--finish"><div class="ev-main"><span class="ev-title">FINISH</span>' +
          '<span class="ev-sub">' + (e.at ? 'Back at the barn about ' + esc(e.at) : '') + '</span></div></div>';
      }
      var idx = d.stops.indexOf(e);
      var open = state.openStop === e.order_id;
      /* THE PROMISE ON ITS OWN LINE (loop 2): appended to the arrival window it
         wrapped mid-time at 390px and could push a 320px phone sideways. */
      var promiseBit = e.promise
        ? '<span class="ev-sub ev-promise' + (e.keeps === false ? ' ev-promise--bad' : '') + '">' +
            (e.keeps === false ? 'MISSES the promise: ' : 'Promised ') + esc(e.promise) + '</span>'
        : '';
      return '<div class="ev ev--stop' + (open ? ' ev--open' : '') + '" data-stop="' + esc(e.order_id) + '" ' +
          'data-driver="' + esc(d.id) + '" data-index="' + idx + '">' +
        (editing
          ? '<button type="button" class="ev-handle" data-drag-handle aria-label="Drag ' + esc(e.name) +
              ' to a new place">≡</button>'
          : '<span class="ev-seq" aria-hidden="true">' + esc(e.seq) + '</span>') +
        '<button type="button" class="ev-main ev-tap" data-act="stop-open" data-id="' + esc(e.order_id) + '" ' +
          'aria-expanded="' + (open ? 'true' : 'false') + '">' +
          '<span class="ev-title">' + esc(e.name) + '</span>' +
          (referrals[e.order_id] ? '<span class="ev-sub">' + refBadge(e.order_id) + '</span>' : '') +
          '<span class="ev-sub">' + esc(e.wood) + (e.amount === 0 ? ' · NO PAYMENT DUE' : '') + '</span>' +
          (e.window ? '<span class="ev-sub">Arrives ' + esc(e.window) + '</span>' : '') + promiseBit +
        '</button>' +
        (editing
          ? '<span class="ev-updown">' +
              '<button type="button" class="btn btn--quiet btn--sm" data-act="stop-up" data-id="' + esc(e.order_id) + '" ' +
                'data-driver="' + esc(d.id) + '"' + (idx === 0 ? ' disabled' : '') +
                ' aria-label="Move ' + esc(e.name) + ' earlier">↑</button>' +
              '<button type="button" class="btn btn--quiet btn--sm" data-act="stop-down" data-id="' + esc(e.order_id) + '" ' +
                'data-driver="' + esc(d.id) + '"' + (idx === d.stops.length - 1 ? ' disabled' : '') +
                ' aria-label="Move ' + esc(e.name) + ' later">↓</button>' +
            '</span>'
          : '') +
        (open ? stopActionsHtml(e, d, m, idx) : '') +
      '</div>';
    }).join('');
    return '<section class="card route" data-route="' + esc(d.id) + '">' + head +
      '<div class="rt-events">' + body + '</div></section>';
  }

  /* THE FEW BUSINESS OVERRIDES A STOP HAS, only when it is tapped. */
  /* Only drivers the planner can give a delivery to: said yes, nothing blocking
     them (a truck on file with a known size, trained), and a truck chosen.
     Offering anybody else is offering a choice the server will refuse. */
  function plannableOthers(m, fromDriver) {
    return m.yes.filter(function (x) {
      return x.driver_id !== fromDriver && x.eligible !== false && !x.needs_truck_choice;
    });
  }

  function stopActionsHtml(e, d, m, idx) {
    var others = plannableOthers(m, d.id);
    return '<div class="ev-actions">' +
      (!m.sent && idx > 0
        ? '<button type="button" class="btn btn--quiet btn--sm" data-act="stop-first" data-id="' +
            esc(e.order_id) + '">MAKE FIRST</button>' : '') +
      (!m.sent && others.length
        ? '<button type="button" class="btn btn--quiet btn--sm" data-act="stop-driver" data-id="' +
            esc(e.order_id) + '" data-driver="' + esc(d.id) + '">ANOTHER DRIVER</button>' : '') +
      '<button type="button" class="btn btn--quiet btn--sm" data-act="order-edit" data-id="' +
        esc(e.order_id) + '">OPEN ORDER</button>' +
    '</div>';
  }

  function paintReviewTools(m) {
    var host = el('reviewTools');
    if (!host) return;
    if (!m.planLoaded || !m.hasPlan) { host.innerHTML = ''; return; }
    host.innerHTML = (!m.sent ? ledgerHtml(m) : '') + '<div class="rvtools">' +
      (!m.sent
        ? '<button type="button" class="btn btn--quiet btn--sm" data-act="edit-route" aria-pressed="' +
            (state.editRoute ? 'true' : 'false') + '">' + (state.editRoute ? 'DONE EDITING' : 'EDIT ROUTE') + '</button>'
        : '') +
      '<button type="button" class="btn btn--quiet btn--sm" data-act="review-map" aria-pressed="' +
        (state.showMap ? 'true' : 'false') + '">' + (state.showMap ? 'HIDE MAP' : 'MAP') + '</button>' +
      '</div>' +
      (m.decided && !m.sent
        ? '<p class="rv-mine">Includes your changes' +
            '.' + (m.versusHsf && m.versusHsf.says ? ' Compared with HSF’s plan: ' + esc(String(m.versusHsf.says).replace(/^./, function (c) { return c.toLowerCase(); })) : '') + ' ' +
            '<button type="button" class="linkbtn" data-act="pin-reset">Back to HSF’s plan</button></p>'
        : '') +
      (m.refused && !m.sent ? '<p class="rv-refused">' + esc(m.refused.says || '') + ' HSF is showing its own plan.</p>' : '') +
      (state.editRoute && !m.sent
        ? '<p class="sub rv-hint">Drag a stop by its handle, or use the arrows. HSF works out the loads and times again after each move.</p>'
        : '');
  }

  function paintEditBanner(m) {
    var host = el('reviewEdit');
    if (!host) return;
    var e = state.lastEdit;
    if (state.deciding) {
      host.innerHTML = '<div class="rvedit rvedit--busy" role="status"><strong>Working out the day again…</strong></div>';
      return;
    }
    if (!e || e.date !== state.routeDate) { host.innerHTML = ''; return; }
    if (e.refused) {
      host.innerHTML = '<div class="rvedit rvedit--no" role="status"><strong class="rvedit-head">CAN’T DO THAT</strong>' +
        '<p class="rvedit-why">' + esc(e.refused) + '</p><p class="sub">Nothing was changed.</p></div>';
      return;
    }
    if (e.unknown) {
      host.innerHTML = '<div class="rvedit rvedit--unknown" role="status"><strong class="rvedit-head">NOT SURE IT SAVED</strong>' +
        '<p class="rvedit-why">' + esc(e.unknown) + '</p></div>';
      return;
    }
    if (e.already) {
      host.innerHTML = '<div class="rvedit rvedit--ok" role="status"><strong class="rvedit-head">' +
        esc(e.recovered ? 'SAVED' : (e.says || 'Already like that.')) + '</strong>' +
        (e.recovered ? '<p class="sub">The reply was lost, so HSF checked. The route below is current.</p>' : '') +
        '</div>';
      return;
    }
    var c = e.change || {};
    var lines = (c.lines || []).slice();
    var others = (c.moved || []).filter(function (x) { return x.order_id !== e.orderId; }).length;
    if (others) lines.push('HSF also moved ' + wsN(others, 'other delivery', 'other deliveries') + ' to fit the day');
    host.innerHTML = '<div class="rvedit rvedit--ok" role="status">' +
      '<strong class="rvedit-head">' + esc(String(c.headline || 'Updated').toUpperCase()) + '</strong>' +
      (lines.length ? '<ul class="rvedit-lines">' + lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>' : '') +
      (e.recovered ? '<p class="sub">The reply was lost, so HSF checked. It saved.</p>' : '') +
      (e.undo ? '<button type="button" class="btn btn--quiet btn--sm" data-act="edit-undo">UNDO</button>' : '') +
    '</div>';
  }

  function paintReviewDetails(m) {
    var host = el('reviewDetailsBody');
    if (!host) return;
    var pl = m.plan, t = pl && pl.route_view && pl.route_view.totals;
    if (!pl || !t) { host.innerHTML = '<p class="sub">No figures for this day yet.</p>'; return; }
    var degraded = String(pl.travel_basis || '').toUpperCase() !== 'REAL_ROAD_DATA';
    var trucks = ((pl.route_view && pl.route_view.drivers) || []).filter(function (d) {
      return d.capacity_juniors !== null && d.capacity_juniors !== undefined;
    }).map(function (d) {
      return '<li>' + esc(d.driver_name || 'Driver') + ': ' + esc(d.truck_name || 'truck') +
        ' holds about ' + esc(juniors2(d.capacity_juniors)) +
        (Number(d.capacity_juniors) === 1 ? ' Junior' : ' Juniors') +
        (d.capacity_evidence && d.capacity_evidence !== 'OBSERVED' ? ' (not yet measured on a real load)' : '') +
        '</li>';
    }).join('');
    /* WHY EACH LOAD IS COUNTED OR NOT (5.0H.81F). HSF decides; Lyle reads the
       reason here and never has to approve it. */
    var counts = (m.drivers || []).map(function (d) {
      var lines = d.events.filter(function (e) { return e.kind === 'LOAD' && e.count; }).map(function (e) {
        return 'Load ' + e.load_number + ': ' + (e.count.count === 'COUNT'
          ? 'COUNT' + (e.count.target ? ' ' + e.count.target + ' pieces' : '') +
            '. The last load of the day, so the driver counts it once: the pieces still to deliver plus 5%, which fits the truck.'
          : 'NO COUNT. Another trip to the barn comes later, so the driver fills the truck and counts nothing.');
      });
      return lines.length ? '<li><strong>' + esc(d.name) + '</strong><br>' + lines.map(esc).join('<br>') + '</li>' : '';
    }).join('');
    host.innerHTML =
      (counts ? '<p class="sub"><strong>Barn counts</strong></p><ul class="tight rvcounts">' + counts + '</ul>' : '') +
      (trucks ? '<ul class="tight rvtrucks">' + trucks + '</ul>' : '') +
      '<p class="sub">About ' + esc(t.paid_display || '—') + ' of paid driver time' +
        (t.labor_display ? ', about ' + esc(t.labor_display) + ' of labour' : '') +
        '. ' + esc(t.service_display || '') + ' with customers.</p>' +
      (degraded
        ? '<p class="sub">Road data was not available, so drive times are estimates. Read the stop order before sending.</p>'
        : '<p class="sub">Stop order uses real driving times.</p>') +
      (degraded ? missingInputsHtml(m.env && m.env.missing_inputs) : '');
  }

  function paintReviewBar(m) {
    var host = el('reviewBar');
    if (!host) return;
    /* ABOVE THE TAB BAR (loop 1). The tabs are fixed to the bottom of the
       phone; a bar stuck at bottom 0 would sit behind them, exactly where the
       send button has to be seen. Measured, so large text moves it too. */
    var tabs = document.querySelector('.tabs');
    host.style.bottom = (tabs && getComputedStyle(tabs).position === 'fixed' ? tabs.offsetHeight : 0) + 'px';
    /* WHILE EDITING THE ROUTE the bar sits after the route instead of over it (Q3): every stop's drag
       handle must be reachable, and the edit, not the send, is the task on screen. */
    host.classList.toggle('rvbar--static', !!state.editRoute && !m.sent);
    if (!m.hasPlan) { host.innerHTML = ''; host.removeAttribute('data-send-state'); measureSendBar(); return; }
    /* ONE PERSISTENT SEND OUTCOME (Q3 S1). Whatever the tap said, this is what stays: read from the
       server's last commit, so a reload or a reopened app says the same thing. */
    if (m.sent) {
      host.setAttribute('data-send-state', 'SENT');
      var sw = sentWords(m);
      host.innerHTML = '<div class="sendbox sendbox--sent" role="status">' +
          '<p class="sendbox-head rvbar-line okline" data-send-head>' + esc(sw.head) + '</p>' +
          '<p class="sendbox-line" data-sent-line>' + esc(sw.line) + '</p>' +
        '</div>' +
        (m.repair ? '<button type="button" class="btn btn--primary btn--big" data-act="plan-repair" data-primary="1">REVIEW REPAIR</button>' : '');
      measureSendBar();
      return;
    }
    if (state.approving && state.approving.date === m.date) {
      host.setAttribute('data-send-state', 'SENDING');
      host.innerHTML = '<div class="sendbox" role="status"><p class="sendbox-head" data-send-head>SENDING…</p>' +
        '<p class="sendbox-line">Sending the whole day. Do not close the app.</p></div>' +
        '<button type="button" class="btn btn--primary btn--big planbtn" data-act="approve-all" data-primary="1" disabled>SENDING…</button>' +
        '<p class="statusline" id="approveState" hidden></p>';
      measureSendBar();
      return;
    }
    var draft = m.plan && m.plan.plan_kind === 'CAPACITY_DRAFT';
    var check = draft ? '<label class="check-inline rvbar-check"><input type="checkbox" id="orderChecked"> ' +
      'I have read the stop order and it makes sense</label>' : '';
    var note = state.sendNote && state.sendNote.date === m.date
      ? '<p class="sendbox-note' + (state.sendNote.keep ? ' sendbox-note--keep' : '') + '" data-send-note>' + esc(state.sendNote.text) + '</p>' : '';
    var blockers = m.blockers || [];
    if (blockers.length) {
      /* N THINGS TO FIX, the next one first, with the one button that fixes it (S2, S4). The bar is
         slim so it fits above the tabs at any text size: the head, the blocker in a few words, the
         FIX. Every blocker in full, and the demoted send, are in the list at the top of the review. */
      var notSent = sendWasRefused(m);
      host.setAttribute('data-send-state', notSent ? 'NOT_SENT' : 'BLOCKED');
      var b = blockers[0];
      host.innerHTML = '<div class="sendbox sendbox--blocked" role="status">' +
          '<div class="sendbox-top"><p class="sendbox-head" data-send-head>' + (notSent ? 'NOT SENT · ' : '') +
              esc(blockers.length === 1 && b.title ? b.title : thingsWord(blockers.length)) + '</p>' +
            (blockers.length > 1 ? '<button type="button" class="linkbtn sendbox-all" data-act="send-see-all">See all ' + blockers.length + '</button>' : '') +
          '</div>' +
          note +
          '<p class="sendbox-line" data-send-first="' + esc(b.code || '') + '">' + esc(b.short || b.what || '') + '</p>' +
          fixBtn(b, true) +
        '</div>';
      measureSendBar();
      return;
    }
    host.setAttribute('data-send-state', 'READY');
    host.innerHTML = '<div class="sendbox sendbox--ready"><p class="sendbox-head" data-send-head>READY TO SEND</p>' + note + '</div>' +
      check +
      '<button type="button" class="btn btn--primary btn--big planbtn" data-act="approve-all" data-primary="1"' +
        (state.deciding ? ' disabled' : '') + '>APPROVE &amp; SEND</button>' +
      '<p class="statusline" id="approveState" hidden></p>';
    measureSendBar();
  }

  function sendWasRefused(m) {
    return !!((m.outcome && m.outcome.state === 'NOT_SENT') || (state.sendRefusal && state.sendRefusal.date === m.date));
  }
  /* The fixed send bar's height, so the end of the route is never hidden behind it (S17). */
  function measureSendBar() {
    var rb = el('reviewBar');
    if (rb && rb.innerHTML) {
      /* LARGE TEXT KEEPS THE BAR SLIM (S16): when the bar would take more than about two fifths of
         the screen above the tabs, the blocker's few words drop out of the bar (they are in the list
         at the top, in full) and the head and the one button stay. Hidden, never clipped. */
      rb.classList.remove('rvbar--tight');
      if (rb.classList.contains('rvbar--static')) { document.documentElement.style.setProperty('--rvbar-h', '0px'); return; }
      var nav = el('tabs');
      var room = window.innerHeight - (nav && !nav.hidden ? nav.getBoundingClientRect().height : 0);
      if (rb.getBoundingClientRect().height > room * 0.4) rb.classList.add('rvbar--tight');
    }
    var fixed = rb && rb.innerHTML && !rb.classList.contains('rvbar--static');
    var h = fixed ? Math.ceil(rb.getBoundingClientRect().height) : 0;
    document.documentElement.style.setProperty('--rvbar-h', h + 'px');
  }

  /* EVERY BLOCKER IN FULL, EACH WITH WHO ACTS AND ITS FIX (S2), at the top of the review where the
     day is read; the fixed bar below carries the next one and the one primary FIX. */
  function paintSendPanel(m) {
    var host = el('sendPanel');
    if (!host) return;
    var bs = (!m.sent && !(state.approving && state.approving.date === m.date) && m.blockers) || [];
    if (!bs.length) { host.innerHTML = ''; host.hidden = true; return; }
    host.hidden = false;
    host.innerHTML = '<section class="card sendlist" aria-labelledby="sendListH" data-send-list>' +
      '<h2 class="sendlist-h" id="sendListH">' + (sendWasRefused(m) ? 'NOT SENT · ' : '') + esc(thingsWord(bs.length)) +
        ' before this day can be sent</h2>' +
      '<ol class="sendlist-items">' + bs.map(function (b, i) { return blockerHtml(b, i, false); }).join('') + '</ol>' +
      /* ONE PRIMARY ACTION IS STYLING (memory rule): the send is demoted, never removed. HSF checks
         again when it is tapped, and says the same thing if nothing changed. */
      '<button type="button" class="btn btn--quiet btn--sm planbtn planbtn--blocked" data-act="approve-all"' +
        (state.deciding ? ' disabled' : '') + '>APPROVE &amp; SEND</button>' +
      '<p class="statusline" id="approveState" hidden></p>' +
      '</section>';
  }


  /* ---------- EDITING: every change is a decision the server plans with ---------- */
  function decisionLanded(pins, body) {
    var mine = (pins || []).filter(function (p) { return p.order_id === body.order_id; });
    if (body.action === 'ASSIGN') {
      return mine.some(function (p) { return p.kind === 'DRIVER' && p.target_driver_id === body.driver_id; });
    }
    if (body.action === 'MOVE') {
      return mine.some(function (p) { return p.kind === 'SEQUENCE' && (!body.driver_id || p.target_driver_id === body.driver_id); });
    }
    if (body.action === 'FIRST') {
      return mine.some(function (p) { return p.kind === 'FIRST' || (p.kind === 'SEQUENCE' && Number(p.seq_rank) === 0); });
    }
    if (body.action === 'RESTORE') {
      var ids = body.order_ids || [];
      var live = (pins || []).filter(function (p) { return ids.indexOf(p.order_id) !== -1; });
      return live.length === (body.rows || []).length;
    }
    return false;
  }

  function decide(body, what, orderId) {
    var date = state.routeDate;
    var payload = { date: date };
    for (var k in body) if (Object.prototype.hasOwnProperty.call(body, k)) payload[k] = body[k];
    state.deciding = true;
    state.openStop = null;
    paintReview();
    /* THE SAME INTENT, THE SAME KEY. Every body is absolute — "after that stop,
       on that driver" — so resending it after a lost reply cannot move a stop
       twice, and the transport is allowed to try once more before it checks. */
    var intent = 'dec_' + date + '_' + [body.action, body.order_id || '', body.driver_id || '',
      body.after_order_id === null ? 'top' : (body.after_order_id || '')].join('_');
    return mutate('/operator/route-pins', payload, {
      intent: intent, keyField: 'write_key', sameKeyRetry: true,
      verify: function () {
        return api('/operator/route-pins?date=' + encodeURIComponent(date)).then(function (d) {
          return decisionLanded((d && d.pins) || [], body);
        });
      }
    }).then(function (out) {
      state.deciding = false;
      if (state.routeDate !== date) return null;
      var data = out.data || {};
      if (out.state === 'COMMITTED' || out.state === 'SAVED') {
        state.lastEdit = { date: date, what: what, orderId: orderId || null, already: !!data.already,
          says: data.says || null, change: data.change || null, undo: data.undo || null,
          recovered: out.state === 'SAVED' };
      } else if (out.state === 'REJECTED') {
        state.lastEdit = { date: date, what: what, orderId: orderId || null, refused: out.message };
      } else {
        state.lastEdit = { date: date, what: what, orderId: orderId || null, unknown: mutationWords(out, what) };
      }
      paintReview();
      return loadPlan();
    });
  }

  function stopOrder(driverId) {
    var m = dayModel();
    var d = m.drivers.filter(function (x) { return x.id === driverId; })[0];
    return d ? d.stops.map(function (s) { return s.order_id; }) : [];
  }

  function moveStopBy(orderId, driverId, step) {
    var list = stopOrder(driverId);
    var i = list.indexOf(orderId);
    if (i < 0) return null;
    var j = i + step;
    if (j < 0 || j >= list.length) return null;
    var without = list.filter(function (x) { return x !== orderId; });
    var after = j === 0 ? null : without[j - 1];
    return decide({ action: 'MOVE', order_id: orderId, driver_id: driverId, after_order_id: after },
      step < 0 ? 'Moving it earlier' : 'Moving it later', orderId);
  }

  function openAnotherDriverSheet(orderId, fromDriver) {
    var m = dayModel();
    var planFor = {};
    m.drivers.forEach(function (d) { planFor[d.id] = d; });
    var name = '';
    m.drivers.forEach(function (d) { d.stops.forEach(function (s) { if (s.order_id === orderId) name = s.name; }); });
    var options = plannableOthers(m, fromDriver);
    openSheet({ title: 'Who takes ' + (name || 'this delivery') + '?', okLabel: null,
      subtitle: 'HSF works out the loads, the reload and the times for both routes.',
      body: options.map(function (x) {
        var p = planFor[x.driver_id];
        return '<button type="button" class="btn btn--quiet sheetpick" data-act="stop-assign" ' +
          'data-id="' + esc(orderId) + '" data-driver="' + esc(x.driver_id) + '">' +
          '<strong>' + esc(x.driver_name || 'Driver') + '</strong>' +
          '<span class="sub">' + (p ? esc(wsN(p.deliveries, 'delivery', 'deliveries')) +
            (p.finish ? ' · done about ' + esc(p.finish) : '') : 'No deliveries yet') + '</span></button>';
      }).join('') || '<p class="empty">Nobody else has said yes for this day.</p>' });
  }

  /* DRAG TO REORDER, WITH THE ARROWS AS THE EQUAL ALTERNATIVE.
     Pointer events cover a finger and a mouse the same way; the handle carries
     touch-action:none so the drag does not scroll the page. A drop onto another
     driver's route moves the delivery to that driver at that place. */
  function wireStopDrag(m) {
    if (!state.editRoute || m.sent) return;
    var handles = document.querySelectorAll('[data-drag-handle]');
    for (var i = 0; i < handles.length; i++) handles[i].addEventListener('pointerdown', startStopDrag);
  }

  function startStopDrag(ev) {
    if (state.deciding) return;
    var handle = ev.currentTarget;
    var row = handle.closest('.ev--stop');
    if (!row) return;
    ev.preventDefault();
    try { handle.setPointerCapture(ev.pointerId); } catch (e) { /* older browsers */ }
    var startY = ev.clientY, target = null;
    var marker = document.createElement('div');
    marker.className = 'ev-drop';
    row.classList.add('ev--dragging');
    var findTarget = function (y) {
      var rows = document.querySelectorAll('.ev--stop');
      for (var i = 0; i < rows.length; i++) {
        if (rows[i] === row) continue;
        var r = rows[i].getBoundingClientRect();
        if (y >= r.top && y <= r.bottom) return { row: rows[i], before: y < r.top + r.height / 2 };
      }
      return null;
    };
    var move = function (e2) {
      row.style.transform = 'translateY(' + (e2.clientY - startY) + 'px)';
      target = findTarget(e2.clientY);
      if (target) {
        target.row.parentNode.insertBefore(marker, target.before ? target.row : target.row.nextSibling);
      } else if (marker.parentNode) {
        marker.parentNode.removeChild(marker);
      }
    };
    var up = function () {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      row.style.transform = '';
      row.classList.remove('ev--dragging');
      if (marker.parentNode) marker.parentNode.removeChild(marker);
      if (!target) return;
      var orderId = row.getAttribute('data-stop');
      var driverId = target.row.getAttribute('data-driver');
      var route = target.row.closest('.route');
      var peers = [].slice.call(route.querySelectorAll('.ev--stop')).filter(function (r) {
        return r.getAttribute('data-stop') !== orderId;
      });
      var at = peers.indexOf(target.row);
      var after = target.before ? (at > 0 ? peers[at - 1].getAttribute('data-stop') : null)
        : target.row.getAttribute('data-stop');
      decide({ action: 'MOVE', order_id: orderId, driver_id: driverId, after_order_id: after },
        'Moving it', orderId);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }


  /* ---------------------------------------------------------------------------
     THE DAY BY DRIVER (5.0H.19, Parts 6, 7, 8)

     What each driver's Saturday actually is: the customers in order, the money,
     the estimated work, and the barn reload drawn where it happens rather than
     explained in a paragraph. EARLIER and LATER are large buttons because this
     is a phone, in a barn, sometimes with gloves on.
     --------------------------------------------------------------------------- */
  /* LOAD FIGURES A PERSON WOULD SAY OUT LOUD.

     The optimizer works in junior-equivalents to three decimals because it has
     to; Harlan does not. "1.523 of 1.55, 0.027 left" is arithmetic nobody asked
     to see, and the false precision implies a measurement HSF does not have.
     One decimal, and the word Juniors. */
  /* "1 Junior", not "JUNIOR". The order's own item summary is preferred; this
     is the fallback for the legacy single-package column. */
  function humanPackage(pkg) {
    var p = String(pkg || '').trim();
    if (!p) return '';
    return '1 ' + p[0].toUpperCase() + p.slice(1).toLowerCase();
  }
  /* "Sat Jun 9", not "2181-06-09". */
  function shortDay(iso) {
    var d = new Date(String(iso) + 'T12:00:00Z');
    return isNaN(d) ? String(iso)
      : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  function juniors(n) {
    if (n === null || n === undefined || isNaN(Number(n))) return '\u2014';
    return String(Math.round(Number(n) * 10) / 10);
  }

  /* THE SAME NUMBER, WITHOUT THE ROUNDING THAT HID IT (5.0H.80).

     A load of 2.048 Juniors printed as "2 of 2.7" reads as comfortable. The
     owner is being asked whether wood fits in a truck, so the number he is
     shown has to be the number the engine used. */
  function juniors2(n) {
    if (n === null || n === undefined || isNaN(Number(n))) return '\u2014';
    return Number(n).toFixed(2);
  }

  /* "2 deliveries · 430 pieces" — what is physically going on the truck. */
  function loadPhysicalWords(seg) {
    var parts = [];
    var d = Number(seg.deliveries || (seg.orders || []).length) || 0;
    if (d) parts.push(d + (d === 1 ? ' delivery' : ' deliveries'));
    if (seg.pieces_total !== null && seg.pieces_total !== undefined) {
      parts.push(seg.pieces_total + ' pieces');
    }
    return parts.join(' \u00b7 ');
  }

  /* The customer's promise, in the customer's own words.

     The screen used to print "time commitment", which told Harlan that a promise
     existed and not what it was — so he had to open the order to find out
     whether the driver has to be there by ten or by four.

     Shown verbatim, deliberately. An earlier version shouted anything that did
     not start with a digit, turning "before 11:00" into "BEFORE 11:00" — which
     is not what the customer said and reads as the app raising its voice. The
     pill around it is the emphasis. */
  function promiseWords(text) {
    return String(text || '').trim();
  }


  /* ---------------------------------------------------------------------------
     THE DAY ON A REAL MAP (5.0H.49B)

     WHAT THIS REPLACED, AND WHY. The first version drew each stop as a dot on a
     blank canvas and joined them with dashed straight lines labelled "the order
     of the visits". It was honest — it said in a paragraph underneath that the
     lines were not roads — and it was useless, because the single most valuable
     thing a route map does is show you at a glance that a driver is crossing the
     county twice, and a straight line looks identical whether the roads agree
     with it or not. A picture that needs an essay to explain what it is not has
     already failed.

     So there is no schematic here any more. Either this is a street map with the
     actual driving route on it, or it says the map is unavailable and gets out
     of the way — the route list below is unaffected and is what SEND uses.

     THE LINE IS GOOGLE'S ANSWER TO HSF'S QUESTION. The server asks for the road
     shape of exactly the order the optimizer chose, with waypoint optimisation
     off, and refuses any answer that comes back re-ordered. Google draws the
     plan; it never chooses it. See _lib/route-geometry.mjs.
     --------------------------------------------------------------------------- */
  /* Blue first: the app's red is REVIEW & SEND and "plan misses this", so a
     red route beside a blue one read as the route with a problem. */
  var LANES = ['#1d4ed8', '#047857', '#a16207', '#6d28d9', '#be185d', '#b91c1c',
               '#0f766e', '#c2410c'];
  var gmapsLoading = null;

  /* The Maps JavaScript API, loaded once, with a BROWSER key the server hands
     over — never the server's own Routes secret, which must never reach a
     browser. */
  function loadGoogleMaps(key) {
    if (window.google && window.google.maps) return Promise.resolve(window.google.maps);
    if (gmapsLoading) return gmapsLoading;
    gmapsLoading = new Promise(function (resolve, reject) {
      var cb = 'hsfMapsReady';
      window[cb] = function () { resolve(window.google.maps); };
      var sc = document.createElement('script');
      sc.async = true;
      sc.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) +
        '&callback=' + cb + '&libraries=geometry';
      sc.onerror = function () { reject(new Error('The map could not be loaded.')); };
      document.head.appendChild(sc);
    });
    return gmapsLoading;
  }

  /* THE DAY, DRAWN WITHOUT A STREET MAP (owner-review-train-3).

     One colour per driver, a numbered pin for every stop in the order the driver delivers them (the same numbers as
     the list below), a black B for the barn. Positions are the stops' own coordinates scaled to fit, so near is near
     and far is far; there are NO lines between the pins, because a straight line between two houses is not a road
     (5.0H.49B) and this drawing does not pretend to know the roads. It is the day at a glance, never a route. */
  function staticMapPoints(map) {
    var out = { stops: [], barn: null, drivers: [] };
    (map.drivers || []).forEach(function (d, i) {
      var colour = LANES[i % LANES.length], n = 0;
      (d.legs || []).forEach(function (leg) {
        if (!out.barn && leg.at_home_base && leg.place && typeof leg.place.lat === 'number' && typeof leg.place.lng === 'number') {
          out.barn = { lat: leg.place.lat, lng: leg.place.lng };
        }
        (leg.stops || []).forEach(function (st) {
          n++;
          if (typeof st.lat === 'number' && typeof st.lng === 'number') {
            out.stops.push({ lat: st.lat, lng: st.lng, n: st.seq || n, colour: colour, driver: d.driver_id,
              name: st.customer_name || 'Customer', done: st.status === 'COMPLETED' });
          }
        });
      });
      out.drivers.push({ id: d.driver_id, first: wsFirst(d.driver_name), colour: colour });
    });
    return out;
  }
  function paintStaticMap(host, map) {
    var pts = staticMapPoints(map);
    var all = pts.stops.concat(pts.barn ? [pts.barn] : []);
    var W = 360, H = 250, PAD = 26;
    var minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    all.forEach(function (p) {
      minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
      minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
    });
    /* East-west degrees are shorter than north-south ones at this latitude; scale them so shapes are true. */
    var kx = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    var spanX = Math.max((maxLng - minLng) * kx, 0.004), spanY = Math.max(maxLat - minLat, 0.004);
    var scale = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY);
    var offX = (W - spanX * scale) / 2, offY = (H - spanY * scale) / 2;
    var xy = function (p) {
      return { x: offX + (p.lng - minLng) * kx * scale, y: offY + (maxLat - p.lat) * scale };
    };
    var dots = pts.stops.map(function (p) {
      var c = xy(p);
      return '<g class="smap-stop' + (p.done ? ' smap-stop--done' : '') + '" data-driver="' + esc(p.driver) + '">' +
        '<title>' + esc(p.n + '. ' + p.name) + '</title>' +
        '<circle cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="10" fill="' + p.colour + '" stroke="#fff" stroke-width="2"/>' +
        '<text x="' + c.x.toFixed(1) + '" y="' + (c.y + 4).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">' +
          esc(String(p.n)) + '</text></g>';
    }).join('');
    var barn = '';
    if (pts.barn) {
      var b = xy(pts.barn);
      barn = '<g class="smap-barn"><title>The barn</title>' +
        '<rect x="' + (b.x - 10).toFixed(1) + '" y="' + (b.y - 10).toFixed(1) + '" width="20" height="20" rx="4" fill="#16181d" stroke="#fff" stroke-width="2"/>' +
        '<text x="' + b.x.toFixed(1) + '" y="' + (b.y + 4).toFixed(1) + '" text-anchor="middle" font-size="12" font-weight="800" fill="#fff">B</text></g>';
    }
    var legend = pts.drivers.filter(function (d) { return pts.stops.some(function (p) { return p.driver === d.id; }); })
      .map(function (d) {
        return '<span class="smap-key"><i style="background:' + d.colour + '"></i>' + esc(d.first) + '</span>';
      }).join('') + (pts.barn ? '<span class="smap-key"><i class="smap-key-barn">B</i>Barn</span>' : '');
    document.body.setAttribute('data-hsf-map', 'static;stops=' + pts.stops.length);
    host.innerHTML =
      '<div class="smap" id="mapStatic">' +
        '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="The day’s stops by driver, numbered in delivery order" preserveAspectRatio="xMidYMid meet">' +
          '<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="10" class="smap-bg"/>' +
          barn + dots + '</svg>' +
        '<div class="smap-legend">' + legend + '</div>' +
      '</div>';
  }

  function mapUnavailable(host, card, why) {
    document.body.setAttribute('data-hsf-map', 'unavailable');
    /* ONE LINE. Not an apology, not an explanation of cartography. The route
       list below is current and is what matters. */
    card.hidden = false;
    host.innerHTML = '<p class="sub"><strong>Map unavailable.</strong> ' +
      esc(why || 'The route list below is still current.') + '</p>';
  }

  function paintMap(map) {
    var card = el('mapCard'), host = el('mapBody');
    if (!card || !host) return;
    if (!map || !map.drivers || !map.drivers.length) { card.hidden = true; return; }

    if (!map.basemap || map.basemap.mode !== 'GOOGLE' || !map.basemap.browser_key) {
      /* NO STREET-MAP KEY (owner-review-train-3, owner 2026-10-08: "anything visual is a pro"): where the stops
         have a place on file, a plain drawing of the day instead of a blank card; where they do not, nothing.
         The plan never waits on it. */
      if (staticMapPoints(map).stops.length) { card.hidden = false; paintStaticMap(host, map); return; }
      card.hidden = true;
      return;
    }
    card.hidden = false;

    host.innerHTML =
      '<div class="mp-legend" id="mapLegend"></div>' +
      '<div class="mp" id="mapCanvas"></div>' +
      /* TWO CONTROLS, NOT A CONTROL PANEL (5.0H.54, Parts 32-33, 40).
         FIT DAY is the "put it back" every map needs once a person has moved
         it. EXPAND gives the map the screen without depending on the browser's
         fullscreen, which behaves differently on every iOS version. The hint is
         one short line rather than a paragraph about gestures. */
      '<div class="mp-tools">' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="map-fit">FIT DAY</button>' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="map-expand">EXPAND</button>' +
        '<span class="mp-hint">Drag to move · pinch or +/− to zoom</span>' +
      '</div>' +
      '<div class="mp-strip" id="mapStrip" hidden></div>' +
      mapKeyHtml(map) +
      '<div id="mapDetail" class="mp-detail mp-detail--empty"><p class="sub">Tap a driver, a stop or a reload.</p></div>' +
      '<p class="sub mp-note">' + esc(liveWords(map)) +
        (map.road_geometry && !map.road_geometry.available
          ? ' <strong>No road route for this day:</strong> ' + esc(map.road_geometry.why || '')
          : '') +
      '</p>';

    loadGoogleMaps(map.basemap.browser_key).then(function (gm) {
      drawGoogleMap(gm, map);
    }).catch(function (err) {
      /* THE MAP FAILING IS NOT THE ROUTE FAILING. */
      mapUnavailable(host, card, err.message + ' The route list below is still current.');
    });
  }

  /* NO UNEXPLAINED SYMBOLS (5.0H.50, Part 2).

     A screenshot of this map once showed a black B, numbered circles and an
     orange diamond, and nothing on the screen said what any of them were. A
     person who has to guess at a legend is reading a diagram, not operating a
     business. Every shape the map can draw is named here, in the order a day
     happens, and the amber one says whose job it is. */
  function mapKeyHtml(map) {
    var anyOwner = (map.drivers || []).some(function (d) {
      return (d.legs || []).some(function (l) { return l.owner_brings_wood; }); });
    var anyCustom = (map.drivers || []).some(function (d) {
      return (d.legs || []).some(function (l) { return l.is_reload && !l.at_home_base; }); });
    var anyLive = (map.drivers || []).some(function (d) { return d.live && d.live.position; });
    /* Only named when there IS one. A key that lists a symbol the map is not
       drawing is a lesson, not a key. */
    var anyCurrent = (map.drivers || []).some(function (d) {
      return (d.legs || []).some(function (l) {
        return (l.stops || []).some(function (st) { return st.status === 'CURRENT'; }); }); });
    var item = function (mark, words) {
      return '<span class="mp-legend-item">' + mark + '<span>' + words + '</span></span>';
    };
    /* A KEY, NOT A LESSON (5.0H.51, Part 9A). Six permanent rows of explanation
       above a phone-sized map is more chrome than map. The symbols are ordinary
       — a numbered pin is a stop, a black B is a base — so the key folds away
       and opens on a tap for the one or two a person might genuinely query. */
    return '<details class="mp-keyfold" id="mapKey">' +
      '<summary>Key</summary>' +
      '<div class="mp-key-row">' +
        (anyLive ? item('<span class="mk mk--driver">Cole</span>', 'driver now') : '') +
        item('<span class="mk mk--barn">B</span>', 'barn') +
        item('<span class="mk mk--stop">1</span>', 'stop, in order') +
        (anyCurrent ? item('<span class="mk mk--current">1</span>', 'happening now') : '') +
        item('<span class="mk mk--done">1</span>', 'delivered') +
        item('<span class="mk mk--reload"></span>', anyCustom ? 'reload' : 'barn reload') +
        (anyOwner ? item('<span class="mk mk--owner"></span>', 'you bring it') : '') +
      '</div>' +
    '</details>';
  }

  /* THE SENTENCE UNDER THE MAP, and the most important honesty in this pass.

     "Live" means something different depending on what is on the driver's
     phone. The app-store build keeps reporting with the phone locked; the web
     one reports only while it is open. A dot that has not moved for ten minutes
     means "stuck in traffic" in the first world and "put the phone in a pocket"
     in the second, and the Operator must never have to guess which. */
  function liveWords(map) {
    /* A STATUS, NOT AN ESSAY (5.0H.51, Parts 9E and 23).
     *
     * "2 drivers are sharing location only while the Driver app is open on the
     * phone — not continuous" sat under the map on every screen, every day.
     * It is a true sentence about a platform limitation and it should not
     * dominate an operating screen. Four words carry the same fact, and the
     * limitation disappears entirely the day the native app ships. */
    var live = map.live_location || {};
    if (!live.available) return 'Location: not sharing';
    var native = (live.providers || []).indexOf('NATIVE_BACKGROUND') >= 0;
    var web = (live.providers || []).indexOf('WEB_FOREGROUND') >= 0;
    if (native && !web) return 'Location: live during route';
    if (web && !native) return 'Location: app-open only';
    return 'Location: mixed — some phones report only while the app is open';
  }

  /* A NAME ON THE MAP, not a dot to be decoded. The pill is sized to the word
     so "Cole" and "Dana" both fit, and it is a different SHAPE from everything
     else on the map on purpose: circles are places HSF goes, this is a person
     who is moving. */
  function driverPillIcon(gm, name, colour, stale) {
    var chars = String(name || '').length;
    var a = Math.max(8, chars * 4.4);
    return {
      path: 'M ' + (-a) + ',-11 L ' + a + ',-11 A 11,11 0 0 1 ' + a + ',11 L ' +
            (-a) + ',11 A 11,11 0 0 1 ' + (-a) + ',-11 Z',
      /* A STALE DOT MUST NOT LOOK LIKE A LIVE ONE. Hollow and pale is the
         visual form of "this is where he was". */
      fillColor: stale ? '#ffffff' : colour,
      fillOpacity: 1,
      strokeColor: colour,
      strokeWeight: stale ? 2 : 3,
      scale: 1,
      /* THE NAME FLOATS ABOVE THE TRUCK, NOT ON IT. Centred on the position,
         the pill covered whatever customer the driver happened to be near —
         which is the customer you are most likely to be looking at. The anchor
         lifts the label clear and a separate dot marks the actual spot.
         Raised again in 5.0H.51: at 30px it still sat on a stop marker whose
         own circle is 15px, and a screenshot showed "Cole" across the 3. */
      anchor: new gm.Point(0, 42),
      labelOrigin: new gm.Point(0, 0)
    };
  }

  function drawGoogleMap(gm, data) {
    var canvas = el('mapCanvas');
    if (!canvas) return;
    var gmap = new gm.Map(canvas, {
      mapTypeControl: false, streetViewControl: false, fullscreenControl: false,
      /* ONE FINGER HAS TO MOVE THE MAP (5.0H.54, Parts 29-31).
       *
       * The default gesture handling on a touch device is `auto`, which decides
       * that a map inside a scrolling page should need TWO fingers to pan and
       * shows a "use two fingers" overlay otherwise. On the Saturday screen —
       * which is a long scrolling page — that meant Harlan could not simply drag
       * the map to look down the county, and the failure was silent: the map
       * just did not move. `greedy` gives one-finger pan and pinch zoom, which
       * is what anybody expects of a map on a phone.
       *
       * Page scrolling is protected a different way: the map lives in its own
       * bounded box, and the EXPAND control below gives it the screen when
       * somebody actually wants to explore. */
      gestureHandling: 'greedy',
      /* AND VISIBLE +/− (Part 30). Pinch is not discoverable, and it is
         genuinely hard for somebody holding a phone in one hand at the barn.
         Bottom-right keeps them off the routes, which run north-south. */
      zoomControl: true,
      zoomControlOptions: { position: gm.ControlPosition.RIGHT_BOTTOM },
      cameraControl: false, clickableIcons: false,
      /* Quiet. The route is the subject; the basemap is context. */
      styles: [{ featureType: 'poi', stylers: [{ visibility: 'off' }] },
               { featureType: 'transit', stylers: [{ visibility: 'off' }] }]
    });
    state.gmap = gmap;

    var all = new gm.LatLngBounds();
    var perDriver = {};

    data.drivers.forEach(function (d, di) {
      var colour = LANES[di % LANES.length];
      var bounds = new gm.LatLngBounds();
      var shapes = [];
      var nameMarker = null;

      /* THE ROAD ROUTE. Drawn only when it is real. A driver whose geometry
         failed gets pins and NO line — never a straight one standing in. */
      if (d.road && d.road.available) {
        d.road.polylines.forEach(function (enc) {
          var path = gm.geometry.encoding.decodePath(enc);
          var line = new gm.Polyline({
            path: path, map: gmap, strokeColor: colour,
            strokeOpacity: 0.85, strokeWeight: 5, zIndex: 10 + di
          });
          shapes.push(line);
          path.forEach(function (p) { bounds.extend(p); all.extend(p); });
        });
      }

      /* Stops numbered WITHIN the driver's own route, so "3" always means the
         third place this driver goes. */
      d.legs.forEach(function (leg) {
        if (leg.is_reload && leg.place && leg.place.lat !== null) {
          var rp = new gm.LatLng(leg.place.lat, leg.place.lng);
          bounds.extend(rp); all.extend(rp);
          shapes.push(new gm.Marker({
            position: rp, map: gmap, zIndex: 60,
            title: (leg.at_home_base ? 'Barn reload' : 'Reload · ' + leg.place.name),
            icon: {
              path: 'M 0,-11 L 11,0 L 0,11 L -11,0 z',
              fillColor: leg.owner_brings_wood ? '#b45309' : '#ffffff',
              fillOpacity: 1, strokeColor: colour, strokeWeight: 3, scale: 1
            }
          }));
          shapes[shapes.length - 1].addListener('click', function () {
            paintMapDetail('leg', d.driver_id + '|' + leg.load_number);
          });
        }
        leg.stops.forEach(function (s) {
          if (s.lat === null) return;
          var pos = new gm.LatLng(s.lat, s.lng);
          bounds.extend(pos); all.extend(pos);
          /* THREE KINDS OF STOP, NOT TWO (5.0H.57, Part 50).

             The map shaded finished stops and drew everything else the same
             way, so a Saturday at half past eleven looked like a Saturday at
             eight with some pins filled in. The customer a driver is AT, or
             driving to, is neither history nor a future plan — it is the one
             thing happening — and it now reads differently from both:

               DONE     filled, faded, sitting behind everything
               CURRENT  filled, full size, ringed heavily and on top
               FUTURE   hollow, ordinary weight

             Never "here now" about a person: CURRENT is a fact about a stop
             the driver's own app reported starting, not a claim about where a
             truck is parked. */
          var done = s.status === 'COMPLETED';
          var current = s.status === 'CURRENT';
          var mk = new gm.Marker({
            position: pos, map: gmap,
            /* Earlier stops stack above later ones where two pins overlap, so
               the reading order on the map matches the list; the live customer
               above everything. */
            zIndex: done ? 40
              : 70 + (99 - Number(s.seq)) + (s.status === 'NEXT' ? 100 : 0) + (current ? 300 : 0),
            title: s.customer_name + (current ? ' — happening now' : ''),
            label: { text: String(s.seq), color: (done || current) ? '#ffffff' : colour,
                     fontWeight: '800', fontSize: '12px' },
            icon: {
              path: gm.SymbolPath.CIRCLE,
              scale: current ? 16 : (s.status === 'NEXT' ? 15 : 13),
              fillColor: (done || current) ? colour : '#ffffff',
              fillOpacity: done ? 0.9 : 1,
              strokeColor: current ? '#111111' : colour,
              strokeWeight: current ? 5 : (s.status === 'NEXT' ? 4 : 3)
            },
            opacity: done ? 0.75 : 1
          });
          mk.addListener('click', function () { paintMapDetail('stop', s.order_id); });
          shapes.push(mk);
        });
      });

      /* WHERE THIS DRIVER ACTUALLY IS (5.0H.50).

         Drawn last and highest, because during a shift it is the single most
         useful thing on the screen — and drawn only when a session is open. A
         closed day has no dot at all; the last position of a finished route is
         history and belongs in the detail panel, not on the map pretending to
         be now. */
      if (d.live && d.live.position) {
        var lp = new gm.LatLng(d.live.position.lat, d.live.position.lng);
        bounds.extend(lp); all.extend(lp);
        var first = String(d.driver_name || '').split(' ')[0];
        /* WHERE THE TRUCK IS: a small solid dot, exactly on the position. */
        var here = new gm.Marker({
          position: lp, map: gmap, zIndex: 199 + di,
          title: d.driver_name + ' — ' + (d.live.says || ''),
          icon: { path: gm.SymbolPath.CIRCLE, scale: 6,
                  fillColor: d.live.stale ? '#ffffff' : colour, fillOpacity: 1,
                  strokeColor: colour, strokeWeight: 3 },
          opacity: d.live.stale ? 0.85 : 1
        });
        here.addListener('click', function () { paintMapDetail('driver', d.driver_id); });
        shapes.push(here);

        /* WHO IT IS: the name, lifted clear of the pins underneath.

           AND ONLY WHEN IT CAN BE READ (5.0H.52, Part 29). Lifting the pill off
           the position stopped it covering the customer the driver is standing
           at. It did nothing about the other collision: in ALL mode, two
           drivers working the same end of the county put two name pills on top
           of each other, and neither is legible. Nudging them apart is guesswork
           at every zoom level.

           So the name is drawn when a name is what you are asking for — one
           driver selected, or only one driver out. In ALL mode with several
           drivers the coloured dot and the legend answer "who", and selecting a
           driver brings their name back. Nothing is hidden that was not already
           one tap away. */
        var dot = new gm.Marker({
          position: lp, map: gmap, zIndex: 200 + di,
          title: d.driver_name + ' — ' + (d.live.says || ''),
          label: { text: first, color: d.live.stale ? colour : '#ffffff',
                   fontWeight: '800', fontSize: '12px' },
          icon: driverPillIcon(gm, first, colour, d.live.stale),
          opacity: d.live.stale ? 0.85 : 1
        });
        dot.addListener('click', function () { paintMapDetail('driver', d.driver_id); });
        shapes.push(dot);
        nameMarker = dot;
      }

      perDriver[d.driver_id] = { shapes: shapes, bounds: bounds, colour: colour,
                                 nameMarker: nameMarker };
    });

    if (data.barn && data.barn.lat !== null) {
      var bp = new gm.LatLng(data.barn.lat, data.barn.lng);
      all.extend(bp);
      new gm.Marker({ position: bp, map: gmap, zIndex: 90, title: 'The barn',
        label: { text: 'B', color: '#ffffff', fontWeight: '800', fontSize: '12px' },
        icon: { path: gm.SymbolPath.CIRCLE, scale: 14, fillColor: '#111827',
                fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 2 } });
    }

    state.mapShapes = perDriver;
    state.mapAll = all;

    /* DO NOT FIGHT THE CAMERA THE HUMAN CHOSE (5.0H.54, Part 35).
     *
     * The map is redrawn whenever anything about the day is re-read — a driver
     * event, an ETA recomputation, a repair. Every one of those used to snap
     * the view back to the whole county, so a Harlan who had zoomed into Holly
     * Springs to see where somebody actually was got thrown out of it seconds
     * later, repeatedly, with no way to stay there.
     *
     * So the camera is only ever moved by an EXPLICIT event: the first draw,
     * choosing a driver, FIT DAY, or a new committed route version. Once the
     * person has panned or zoomed, refreshes leave the view exactly where they
     * put it. */
    var keep = state.mapCamera;
    var sameDay = keep && keep.date === state.routeDate;
    if (keep && sameDay && keep.userMoved && keep.center) {
      gmap.setCenter(keep.center);
      gmap.setZoom(keep.zoom);
    } else if (!all.isEmpty()) {
      gmap.fitBounds(all, 40);
    }
    if (!sameDay) state.mapCamera = { date: state.routeDate, userMoved: false };

    /* What the person did, remembered. `dragend` and `zoom_changed` fire for
       programmatic moves too, so the flag is only set from gestures — an
       explicit fit sets `state.mapFitting` while it happens. */
    var remember = function () {
      if (state.mapFitting) return;
      state.mapCamera = { date: state.routeDate, userMoved: true,
                          center: gmap.getCenter(), zoom: gmap.getZoom() };
    };
    gmap.addListener('dragend', remember);
    gmap.addListener('zoom_changed', function () {
      /* A zoom that came from the +/- buttons is still the person's choice. */
      if (state.mapFitting) return;
      remember();
    });
    /* The map opens in ALL mode, so apply the label rule immediately rather
       than waiting for the first tap. */
    applyNameLabels('ALL');

    /* A READ-ONLY FACT FOR THE VISUAL MATRIX. The map's internals live inside
       this closure, so a test cannot count polylines. This data attribute says
       what was drawn — drivers, road lines, pins — and nothing else reads it. */
    var lines = 0, pins = 0;
    Object.keys(perDriver).forEach(function (id) {
      perDriver[id].shapes.forEach(function (sh) {
        if (sh.getPath) lines += 1; else pins += 1; });
    });
    var live = (data.drivers || []).filter(function (d) { return d.live && d.live.position; }).length;
    var staleDots = (data.drivers || []).filter(function (d) {
      return d.live && d.live.position && d.live.stale; }).length;
    document.body.setAttribute('data-hsf-map',
      'drivers=' + data.drivers.length + ';lines=' + lines + ';pins=' + pins +
      ';live=' + live + ';stale=' + staleDots);

    /* A compact selector. Real names, no fixture suffixes — the names come from
       the canonical plan, which is where a driver's identity lives. */
    var legend = el('mapLegend');
    if (legend) {
      /* FIRST NAMES, so ALL and two drivers fit one row on a phone. A last
         initial is added only when two drivers share a first name — the full
         name is one tap away on the route card and in the pill's title. */
      var firsts = {};
      data.drivers.forEach(function (d) {
        var f = String(d.driver_name || '').split(' ')[0];
        firsts[f] = (firsts[f] || 0) + 1;
      });
      var shortName = function (name) {
        var parts = String(name || '').split(' ');
        return firsts[parts[0]] > 1 && parts[1] ? parts[0] + ' ' + parts[1][0] + '.' : parts[0];
      };
      legend.innerHTML =
        '<button type="button" class="mp-key mp-key--all mp-key--on" data-act="map-driver" data-id="ALL">ALL</button>' +
        data.drivers.map(function (d, di) {
          return '<button type="button" class="mp-key" title="' + esc(d.driver_name) +
            '" style="--lane:' + LANES[di % LANES.length] + '" data-act="map-driver" data-id="' +
            esc(d.driver_id) +
            '"><span class="mp-dot' + (d.live && d.live.position ? ' mp-dot--live' : '') +
            '" style="background:' + LANES[di % LANES.length] +
            '"></span>' + esc(shortName(d.driver_name)) +
            ' <span class="sub">' + esc(driverPillWords(d)) + '</span></button>';
        }).join('');
    }
  }

  /* WHAT THE FILTER PILL SAYS (Part 24).

     It used to read "Cole 3 · 5h18m", which is two numbers and no nouns: three
     of what, and whose five hours. Before the day starts it is the size of the
     job. Once the driver is out it is the only thing worth knowing — how far
     through, and when the next customer sees them. */
  function driverPillWords(d) {
    var stops = (d.legs || []).reduce(function (n, l) { return n + l.stops.length; }, 0);
    var done = (d.legs || []).reduce(function (n, l) {
      return n + l.stops.filter(function (s) { return s.status === 'COMPLETED'; }).length; }, 0);
    if (d.live && d.live.position && d.live_eta && d.live_eta.arrives) {
      return done + '/' + stops + ' done · next ' + d.live_eta.arrives;
    }
    if (done > 0) return done + '/' + stops + ' done';
    return stops + (stops === 1 ? ' stop' : ' stops') + ' · ~' +
      String(d.paid_display || '').replace(' ', '');
  }

  /* THE DAY AS A ROW OF THUMB-SIZED TARGETS (5.0H.50).

     A stop on the map is a thirteen-pixel circle, and on a phone several of
     them overlap in the same town. Tapping one is a game. Once a driver is
     selected this strip lays their day out in order — every customer by number,
     every reload as a diamond — and each chip opens the same detail panel the
     marker does. It is the difference between a map you can read and a map you
     can use. */
  function paintStrip(driverId) {
    var host = el('mapStrip'), map = state.map;
    if (!host || !map) return;
    if (!driverId || driverId === 'ALL') { host.hidden = true; host.innerHTML = ''; return; }
    var dv = null;
    map.drivers.forEach(function (d) { if (d.driver_id === driverId) dv = d; });
    if (!dv) { host.hidden = true; host.innerHTML = ''; return; }

    var chips = [];
    (dv.legs || []).forEach(function (leg) {
      if (leg.is_reload) {
        chips.push('<button type="button" class="mp-chip mp-chip--reload' +
          (leg.owner_brings_wood ? ' mp-chip--owner' : '') +
          '" data-act="map-leg" data-id="' + esc(dv.driver_id + '|' + leg.load_number) +
          '" title="' + esc(leg.owner_brings_wood ? 'You bring load ' + leg.load_number
                                                  : 'Reload for load ' + leg.load_number) + '">◆</button>');
      }
      (leg.stops || []).forEach(function (st) {
        chips.push('<button type="button" class="mp-chip' +
          (st.status === 'COMPLETED' ? ' mp-chip--done' : '') +
          (st.status === 'NEXT' ? ' mp-chip--next' : '') +
          '" data-act="map-stop" data-id="' + esc(st.order_id) +
          '" title="' + esc(st.customer_name) + '">' + esc(String(st.seq)) + '</button>');
      });
    });
    host.innerHTML = chips.join('');
    host.hidden = chips.length === 0;
  }

  /* Tap a driver: emphasise their day and fit the map to it. Tap ALL: the whole
     Saturday. Nothing is hidden — dimmed, so the geography stays readable. */
  /* THE LABEL RULE, in one place so the map and the legend cannot disagree.
     Visible when there is one driver to name; hidden when there are several and
     nobody has asked about one of them. */
  function applyNameLabels(driverId) {
    var per = state.mapShapes;
    if (!per) return;
    var named = Object.keys(per).filter(function (id) { return per[id].nameMarker; });
    var showAll = driverId === 'ALL' && named.length <= 1;
    named.forEach(function (id) {
      var on = showAll || id === driverId;
      if (per[id].nameMarker.setVisible) per[id].nameMarker.setVisible(on);
    });
    /* A read-only fact for the visual matrix: how many names are on the map. */
    document.body.setAttribute('data-hsf-map-labels',
      String(named.filter(function (id) { return showAll || id === driverId; }).length));
  }

  /* EVERY DELIBERATE CAMERA MOVE GOES THROUGH HERE, so `remember()` above can
     tell "HSF moved the map" from "a person moved the map". */
  function fitTo(bounds, pad) {
    var gmap = state.gmap;
    if (!gmap || !bounds || bounds.isEmpty()) return;
    state.mapFitting = true;
    gmap.fitBounds(bounds, pad || 40);
    state.mapCamera = { date: state.routeDate, userMoved: false };
    /* fitBounds is asynchronous; the flag has to outlive this tick. */
    setTimeout(function () { state.mapFitting = false; }, 400);
  }

  function fitDay() {
    state.mapFocus = 'ALL';
    fitTo(state.mapAll, 40);
    var legend = el('mapLegend');
    if (legend) {
      Array.prototype.forEach.call(legend.querySelectorAll('.mp-key'), function (b) {
        b.classList.toggle('mp-key--on', b.getAttribute('data-id') === 'ALL');
      });
    }
    applyNameLabels('ALL');
    var per = state.mapShapes || {};
    Object.keys(per).forEach(function (id) {
      per[id].shapes.forEach(function (sh) {
        if (sh.getPath) sh.setOptions({ strokeOpacity: 0.85 });
        else if (sh.setOptions) sh.setOptions({ opacity: 1 });
      });
    });
    paintStrip('ALL');
  }

  function toggleMapExpanded() {
    var card = el('mapCard');
    if (!card) return;
    var on = card.classList.toggle('mp-card--expanded');
    document.body.classList.toggle('mp-body-locked', on);
    var b = card.querySelector('[data-act="map-expand"]');
    if (b) b.textContent = on ? 'CLOSE' : 'EXPAND';

    /* EXPAND MUST MAKE THE ROUTE BIGGER (5.0H.56, Part 29).
     *
     * It did the opposite. The old version told Google to resize and then fit
     * 120 ms later — but the canvas had not finished growing, so the fit was
     * computed against the OLD, smaller box. The div then expanded around that
     * same zoom level, and a route that filled the embedded map became a small
     * cluster adrift in half of north Georgia. Tapping EXPAND made the thing
     * you wanted to look at harder to see.
     *
     * The order has to be: let layout settle → tell Google its size changed →
     * only then fit. Two animation frames is what "layout has settled" actually
     * means in a browser; a timeout is a guess about how slow the phone is.
     *
     * And it fits what is SELECTED. Expanding while looking at one driver and
     * being thrown back to the whole county is the same mistake in a different
     * coat. */
    var refit = function () {
      if (state.gmap && window.google && window.google.maps) {
        window.google.maps.event.trigger(state.gmap, 'resize');
      }
      var sel = state.mapFocus;
      var per = state.mapShapes || {};
      if (sel && sel !== 'ALL' && per[sel] && !per[sel].bounds.isEmpty()) {
        fitTo(per[sel].bounds, 48);
      } else {
        fitTo(state.mapAll, 40);
      }
    };
    if (window.requestAnimationFrame) {
      requestAnimationFrame(function () { requestAnimationFrame(refit); });
    } else {
      setTimeout(refit, 160);
    }
  }

  function focusDriver(driverId) {
    var gmap = state.gmap, per = state.mapShapes;
    if (!gmap || !per) return;
    /* Remembered so EXPAND fits what the person is actually looking at. */
    state.mapFocus = driverId;
    /* SELECTING A DRIVER SHOULD SAY SOMETHING ABOUT THAT DRIVER (5.0H.50).
       It used to only dim the other routes, which answers "which line is his"
       and nothing else. During a shift the question is "where is he and who is
       next", and the panel under the map already exists to answer it. */
    if (driverId && driverId !== 'ALL') paintMapDetail('driver', driverId);
    paintStrip(driverId);
    var legend = el('mapLegend');
    if (legend) {
      Array.prototype.forEach.call(legend.querySelectorAll('.mp-key'), function (b) {
        b.classList.toggle('mp-key--on', b.getAttribute('data-id') === driverId);
      });
    }
    applyNameLabels(driverId);
    Object.keys(per).forEach(function (id) {
      var on = driverId === 'ALL' || id === driverId;
      per[id].shapes.forEach(function (sh) {
        if (sh.getPath) sh.setOptions({ strokeOpacity: on ? 0.85 : 0.15 });
        else if (sh.setOptions) sh.setOptions({ opacity: on ? 1 : 0.25 });
      });
    });
    /* SELECTING A DRIVER FITS THAT DRIVER (Part 34) — an explicit act, so it
       is allowed to move the camera and resets the "person moved it" flag. */
    if (driverId === 'ALL') {
      fitTo(state.mapAll, 40);
    } else if (per[driverId] && !per[driverId].bounds.isEmpty()) {
      fitTo(per[driverId].bounds, 48);
    }
    var host = el('byDriverBody');
    var cardEl = host && host.querySelector('[data-driver="' + driverId + '"]');
    if (cardEl && cardEl.scrollIntoView) cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* One stop or one reload, in the words the route card uses. */
  function paintMapDetail(kind, key) {
    var host = el('mapDetail'), map = state.map;
    if (!host || !map) return;

    /* TAPPING THE DRIVER (5.0H.50, Part 12).

       Four facts and no more: who, when HSF last heard from them, what they are
       doing, and when the next customer sees them. Accuracy in metres is a
       number for an engineer; it appears only when it is bad enough to matter. */
    if (kind === 'driver') {
      var dv = null;
      map.drivers.forEach(function (d) { if (d.driver_id === key) dv = d; });
      if (!dv || !dv.live) return;
      var live = dv.live, eta = dv.live_eta, target = dv.next_target;
      host.classList.remove('mp-detail--empty');
      /* WHAT IS KNOWN, IN THE ORDER IT IS KNOWN (5.0H.51, Part 10).
         Fresh: where he is, then what he is doing. Stale: how old the position
         is, then what the PLAN says next — in the future tense, because HSF has
         no evidence about the present. */
      host.innerHTML =
        '<strong>' + esc(dv.driver_name) + '</strong>' +
        (live.stale ? ' <span class="pill pill--warn">LOCATION DELAYED</span>' : '') +
        '<p class="sub"><strong>' + esc(live.says || '') + '</strong>' +
          (live.position && live.position.accuracy_m > 100
            ? ' · to within ' + Math.round(live.position.accuracy_m) + ' m' : '') + '</p>' +
        (dv.status && dv.status.says ? '<p class="sub">' + esc(dv.status.says) + '</p>' : '') +
        (target
          ? '<p class="sub">' + (live.stale ? 'Next planned: ' : 'Next: ') +
            (target.kind === 'RELOAD'
              ? 'reload at ' + esc(target.name || 'the barn')
              : esc(target.name || '')) +
            /* A LIVE ETA NEEDS A LIVE POSITION. With a stale one the planned
               time is the only honest number, and it is labelled as planned. */
            (!live.stale && eta && eta.arrives
              ? ' · <strong>' + esc(eta.arrives) + '</strong>' +
                (eta.basis === 'ESTIMATE' ? ' (estimated)' : '')
              : (target.planned ? ' · planned ' + esc(target.planned) : '')) + '</p>'
          : '') +
        /* THE OWNER'S OWN JOB, WHERE THE OWNER IS LOOKING (Part 22).
           If Harlan is bringing the wood to a street corner, the useful number
           is not the plan's 11:36 — it is when the truck will actually be
           there, from where it is now. */
        /* THE OWNER'S JOB, SAID THE SAME WAY EVERYWHERE, and only when there is
           a time to say. It printed "Cole there ~—." on a stale driver: an
           obligation with no deadline, which is worse than no line at all. */
        (function () {
          if (!(target && target.kind === 'RELOAD' && target.owner_brings_wood)) return '';
          var by = (!live.stale && eta && eta.arrives) || target.planned || null;
          if (!by) {
            return '<div class="task-inline"><strong>You bring load ' +
              esc(String(target.ref || '')) + ' to ' + esc(target.name || 'the reload') +
              '.</strong> No arrival time until this phone reports again.</div>';
          }
          return '<div class="task-inline"><strong>Have load ' + esc(String(target.ref || '')) +
            ' at ' + esc(target.name || 'the reload') + ' by ' + esc(by) + '.</strong></div>';
        })() +
        (live.is_practice ? '<p class="sub">Practice run — not counted.</p>' : '');
      return;
    }

    if (kind === 'stop') {
      var found = null;
      map.drivers.forEach(function (d) { d.legs.forEach(function (l) {
        l.stops.forEach(function (s) { if (s.order_id === key) found = { s: s, d: d }; }); }); });
      if (!found) return;
      var s = found.s;
      host.classList.remove('mp-detail--empty');
      host.innerHTML = '<strong>' + esc(s.customer_name) + '</strong>' +
        (s.time_commitment ? ' <span class="pill' +
          (s.keeps_promise === false ? ' pill--bad' : '') + '">' +
          esc(promiseWords(s.time_commitment)) +
          (s.keeps_promise === false ? ' — PLAN MISSES THIS' : '') + '</span>' : '') +
        '<p class="sub"><strong>' + esc(s.expected_arrival || '—') + '–' +
          esc(s.expected_finish || '—') + '</strong> · ' +
          esc(String(found.d.driver_name).split(' ')[0]) + ' · stop ' + s.seq +
          ' · ' + esc(String(s.status).toLowerCase()) + '</p>' +
        '<p class="sub">' + esc(s.package_label || '') + ' · ' + esc(s.amount_display || '') + '</p>';
      return;
    }
    var parts = String(key).split('|');
    var drv = null, leg = null;
    map.drivers.forEach(function (d) {
      if (d.driver_id !== parts[0]) return;
      d.legs.forEach(function (l) { if (String(l.load_number) === parts[1]) { drv = d; leg = l; } });
    });
    if (!leg) return;
    host.classList.remove('mp-detail--empty');
    /* THE LIVE ARRIVAL AT THE RELOAD (5.0H.50, Parts 21 and 22).

       This is where knowing the truck's position pays for itself. The plan said
       the driver would be back at 11:36; it is 11:20 and he is still two
       customers away. If the owner is the one bringing the wood to a street
       corner, the difference between those two numbers is the difference
       between waiting twenty minutes in a truck and arriving when the driver
       does. So when there is a live answer it leads, and the planned time is
       kept beside it rather than replaced — the plan is still what the day was
       built on. */
    var liveHere = drv.live_eta && drv.next_target &&
      drv.next_target.kind === 'RELOAD' &&
      String(drv.next_target.ref) === String(leg.load_number) ? drv.live_eta : null;
    var firstName = String(drv.driver_name).split(' ')[0];
    host.innerHTML = '<strong>LOAD ' + leg.load_number + (leg.owner_brings_wood ? ' — BRING WOOD' : ' — RELOAD') + '</strong>' +
      '<p class="sub">' + esc(leg.place.name || '') + '</p>' +
      (liveHere && liveHere.arrives
        ? '<p class="sub"><strong>' + esc(firstName) + ' there ' + esc(liveHere.arrives) +
          '</strong>' + (liveHere.basis === 'ESTIMATE' ? ' (estimated)' : ' — from where he is now') +
          ' · planned ' + esc(leg.driver_expected || '—') + '</p>'
        : '<p class="sub">Driver expected ' + esc(leg.driver_expected || '—') +
          ' · leaves ' + esc(leg.leaves || '—') + '</p>') +
      /* THE NAME APPEARS ONCE. The ETA line already says "Cole there 1:01"; a
         separate line repeating "Cole Ramsey" underneath said nothing new. */
      (liveHere && liveHere.arrives ? '' : '<p class="sub">' + esc(drv.driver_name) + '</p>') +
      /* SAID ONCE (5.0H.51, Part 25). The card used to name the driver and the
         time in the line above and then again in the obligation, so a person
         read "Cole there 1:01" twice in four lines. The obligation is the
         owner's job stated as a job: a load, a place, a time. */
      (leg.owner_brings_wood
        ? '<div class="task-inline"><strong>Have load ' + leg.load_number + ' at ' +
          esc(leg.place.name || 'the reload') + ' by ' +
          esc((liveHere && liveHere.arrives) || leg.driver_expected || '—') + '.</strong></div>'
        : '');
  }

  function loadMap() {
    if (!el('mapCard')) return Promise.resolve(null);
    var forDate = state.routeDate;
    return api('/operator/route-map?date=' + encodeURIComponent(forDate))
      .then(function (m) {
        if (state.routeDate !== forDate) return null;
        state.map = m;
        paintMap(m);
        stampDate('#mapCard', forDate);
        return m;
      })
      .catch(function () {
        /* THE MAP FAILING IS NOT THE ROUTE FAILING (Part 25). The plan, the
           route cards and SEND are all untouched; the card simply is not shown. */
        var card = el('mapCard'); if (card) card.hidden = true;
        return null;
      });
  }


  /* What the engine did not know, said plainly and before the approve button.
     An empty list renders nothing — a reassuring "all inputs present" banner on
     a day that happens to have no orders would be its own kind of lie. */
  function missingInputsHtml(items) {
    /* 5.0H.85: A NOTICE WITH NOTHING TO DO IS NOT SHOWN TO LYLE. "N address(es)
       have never been checked on a map. Nothing to fix today" appeared on every
       review because geocoding is not switched on. It stays in the plan for
       diagnostics; the review screen keeps only what somebody can act on. */
    items = (items || []).filter(function (m) { return m && m.kind !== 'UNVERIFIED_LOCATION'; });
    if (!items.length) return '';
    var order = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    return '<div class="card" style="margin:12px 0 0">' +
      '<h3>What this plan did not know</h3>' +
      items.slice().sort(function (a, b) {
        return (order[a.severity] || 3) - (order[b.severity] || 3);
      }).map(function (m) {
        return '<div class="' + (m.severity === 'HIGH' ? 'reread' : 'note-inline') + '">' +
          '<strong>' + esc(m.what) + '</strong>' +
          (m.who && m.who.length
            ? '<br><span class="sub">' + esc(m.who.slice(0, 6).join(', ')) +
              (m.who.length > 6 ? ' and ' + (m.who.length - 6) + ' more' : '') + '</span>'
            : '') +
          '<br><span class="sub">' + esc(m.do_this) + '</span>' +
          /* The one case with a deliberate override: the Operator knows the
             driver is working even though the app never heard them say so. */
          (m.kind === 'DRIVER_HAS_NOT_ACCEPTED' && m.driver_ids
            ? '<div class="rowcard-actions">' + m.driver_ids.map(function (id, i) {
                return '<button type="button" class="btn btn--quiet btn--sm" ' +
                  'data-act="confirm-driver" data-id="' + esc(id) + '">' +
                  'CONFIRM ' + esc((m.who || [])[i] || 'DRIVER') + ' IS WORKING</button>';
              }).join('') + '</div>'
            : '') +
        '</div>';
      }).join('') +
    '</div>';
  }

  /* WHICH PLAN IS ON SCREEN: the optimizer's, or the one Harlan arranged.

     Before 5.0H.5 the screen only ever loaded the optimizer plan. After
     assigning or reordering a stop by hand, the panel at the top still showed
     the capacity draft — so the APPROVE button was offering to approve a plan
     that was not the arrangement below it, and the board told him to "approve
     the route again" through an endpoint that no longer exists. */
  /* ---------- THE ELIGIBILITY BOARD (5.0H.11, Gate 5) ----------

     Eight categories, said in English, each with the one action that moves it
     forward. Day blockers are rendered SEPARATELY and first, because "no
     driver has said yes" is a fact about the day, not about any order — and
     conflating the two is what made a day with real orders look empty. */

  var CATEGORY_COPY = {
    READY_FOR_THIS_DATE:  { title: 'Ready for this date', tone: 'ok',
      says: 'Everything needed is on file. It can go on a route.' },
    ALREADY_ON_THIS_DATE: { title: 'Already on a route for this date', tone: 'ok',
      says: 'Assigned. Nothing to do here.' },
    ON_ANOTHER_DATE:      { title: 'Wants a different date', tone: 'warn',
      says: 'Dated for another day. Move it here if that is what was agreed.' },
    DATE_NEEDED:          { title: 'No date yet', tone: 'warn',
      says: 'Nobody has said which day this is for.' },
    MISSING_ADDRESS:      { title: 'No address', tone: 'warn',
      says: 'A driver cannot be sent without one.' },
    NEEDS_SOURCE_REVIEW:  { title: 'Needs a look before planning', tone: 'warn',
      says: 'Something about how this arrived needs a decision.' },
    COMPLETED:            { title: 'Delivered', tone: 'quiet', says: 'History.' },
    CANCELED:             { title: 'Cancelled', tone: 'quiet', says: 'History.' }
  };
  var CATEGORY_ORDER = ['READY_FOR_THIS_DATE', 'ALREADY_ON_THIS_DATE', 'ON_ANOTHER_DATE',
                        'DATE_NEEDED', 'MISSING_ADDRESS', 'NEEDS_SOURCE_REVIEW',
                        'COMPLETED', 'CANCELED'];


  /* MOVE TO THIS DATE — one tap, from the row that says it is on the wrong
     day. Confirmed first, because it changes what a driver is asked to do. */
  function moveOrderToDate(orderId) {
    var target = state.routeDate;
    api('/operator/orders/' + orderId).then(function (d) {
      var o = d.order;
      openConfirm({
        title: 'Move to ' + target + '?',
        body: (o.customer_name || 'This order') + ' moves from ' +
          (o.planned_date || o.requested_date || 'no date') + ' to ' + target + '.',
        detail: 'Any day it was already planned for has to be planned again.',
        confirmLabel: 'MOVE IT'
      }, function () {
        api('/operator/orders/' + orderId + '/move', {
          method: 'POST', body: { date: target, expected_revision: o.revision }
        }).then(function (res) {
          toast(res.moved ? 'Moved to ' + target
            : (res.already_on_date ? 'Already on ' + target : 'Nothing changed'));
          loadPlan();
          loadBoard();
        }).catch(function (err) { toast('Not moved: ' + err.message); });
      });
    }).catch(function (err) { toast('Could not open that order: ' + err.message); });
  }


  /* The Operator's truck repair path, reachable from the blocker that names it.
     Shows the evidence, the note, who claimed it and when — the questions
     "why is Saturday blocked" actually needs answered. */
  /* One card per driver: what they owe, what is settled, and the exceptions
     that still need a person. The Operator VERIFIES; the app calculates. */
  function paintDriverMoney(d) {
    var host = el('driverMoneyBody');
    if (!host) return;
    var drivers = d.drivers || [];
    if (!drivers.length) {
      host.innerHTML = '<div class="card"><h3>Per driver</h3>' +
        '<p class="empty">No completed deliveries for ' + esc(shortDay(d.delivery_date)) + ' yet.</p></div>';
      return;
    }

    host.innerHTML = drivers.map(function (c) {
      var money = function (label, value) {
        return '<div class="kv"><dt>' + label + '</dt><dd>' + esc(value) + '</dd></div>';
      };
      var exceptions = []
        .concat((c.unpaid || []).map(function (u) {
          return { what: u.what, who: u.who, action: 'RESOLVE THIS',
                   act: 'UNPAID_RESOLVED', stop: u.route_stop_id, order: u.order_id,
                   /* What they owe, so the sheet can suggest it if they paid. */
                   due: u.expected_cents }; }))
        .concat((c.needs_verification || []).map(function (v) {
          return { what: v.what, who: null, action: 'I SEE THE PAYMENT',
                   act: 'ELECTRONIC_VERIFIED', stop: v.route_stop_id, order: v.order_id,
                   due: v.expected_cents }; }))
        .concat((c.mismatches || []).map(function (m) {
          /* Cash is confirmed by counting it, not by looking in an account.
             Posting ELECTRONIC_VERIFIED for a cash discrepancy set the custody
             state to N/A and erased the record of who was holding the notes. */
          return { what: m.what, who: null, action: m.action || 'CONFIRM THE CORRECT AMOUNT',
                   act: m.is_physical ? 'CASH_RECEIVED' : 'ELECTRONIC_VERIFIED',
                   stop: m.route_stop_id, order: m.order_id,
                   due: m.expected_cents }; }))
        /* PART PAYMENTS (5.0H.21). A customer who paid some of the bill was in
           none of the three lists above — not unpaid, not awaiting
           verification, not a mismatch — so the card showed outstanding money
           and named nobody to call. */
        .concat((c.short_paid || []).map(function (sp) {
          return { what: sp.what, who: sp.who, action: 'COLLECT THE REST',
                   act: 'CASH_RECEIVED', stop: sp.route_stop_id, order: sp.order_id,
                   /* The sheet records the TOTAL recognised for the delivery,
                      not the top-up, so the figure suggested is the full
                      amount — suggesting the shortfall would invite recording
                      $245 as the whole of a $295 delivery. */
                   due: sp.expected_cents }; }));

      return '<div class="card ' + (c.settled ? '' : 'card--warn') + '">' +
        '<div class="card-head"><h3>' + esc(c.driver_name) + '</h3>' +
          '<span class="pill ' + (c.settled ? 'pill--ok' : 'pill--warn') + '">' +
            (c.settled ? 'ALL SQUARE' : esc(c.display.outstanding) + ' OUT') + '</span></div>' +
        '<p class="sub">' + esc(c.summary) + '</p>' +
        '<dl class="kvlist">' +
          money('Cash', c.display.cash) +
          money('Checks', c.display.checks) +
          money('Venmo', c.display.venmo) +
          money('Zelle', c.display.zelle) +
          money('Deliveries', String(c.deliveries)) +
          money('Expected', c.display.expected) +
          money('Reconciled', c.display.reconciled) +
          money('Outstanding', c.display.outstanding) +
          money('Cash/checks still with them', c.display.physical_with_driver) +
        '</dl>' +
        /* Outstanding money nobody's name is on is a mystery, not a task. The
           server works out whether every penny is attributable; if it is not,
           that is said here rather than left for the Operator to notice. */
        (Number(c.outstanding_unattributed_cents) > 0
          ? '<p class="sub warn">Some of what is outstanding is not tied to a ' +
            'named customer on this screen. Open the day\'s stops to see why.</p>'
          : '') +
        (Number(c.tips_cents) > 0
          ? '<p class="sub"><strong>Tips ' + esc(c.display.tips) + '</strong> — the driver’s ' +
            'money. Not counted in any figure above.</p>'
          : '') +
        (exceptions.length
          ? exceptions.map(function (x) {
              return '<div class="blocker">' +
                '<strong>' + esc(x.what) + '</strong>' +
                (x.who ? '<p class="sub">' + esc(x.who) + '</p>' : '') +
                '<button type="button" class="btn btn--dark btn--sm" data-act="money" ' +
                  'data-stop="' + esc(x.stop || '') + '" data-money="' + esc(x.act) + '"' +
                  (x.due ? ' data-due="' + esc(x.due) + '"' : '') + '>' +
                  esc(x.action) + '</button>' +
              '</div>';
            }).join('')
          : '') +
      '</div>';
    }).join('') +
    '<p class="sub">' + esc(d.tips_note || '') + '</p>' +
    '<p class="sub">' + esc(d.basis || '') + '</p>';
  }

  function openTruckSheet(driverId) {
    api('/operator/trucks').then(function (d) {
      var row = (d.drivers || []).filter(function (r) { return r.driver_id === driverId; })[0];
      if (!row) return toast('That driver is not on the active list');
      var p = row.profile || {};
      /* A VIN-derived estimate may only fill a vacuum (no truck, UNKNOWN) or replace itself. */
      var isVinEstimate = p.capacity_evidence === 'ESTIMATED' && /^VIN-DERIVED ESTIMATED/i.test(String(p.evidence_note || ''));
      var canEstimate = !row.profile || !p.capacity_evidence || p.capacity_evidence === 'UNKNOWN' ||
        p.capacity_evidence === 'NO_TRUCK' || isVinEstimate;
      /* WHAT HARLAN ACTUALLY HAS TO FIND OUT (5.0H.20, Parts 6, 7, 8).

         The old sheet opened on truck TYPE and SIZE — dropdowns Harlan has to
         guess at on somebody else's behalf. What he really has is a text
         message from a driver saying "2015 F-150, six and a half foot bed". So
         the form opens with the words the driver will actually say, offers a
         message he can copy to ask for them, and only then gets to the thing
         that decides whether a day can be approved: how much has actually been
         seen to fit.

         Identity NEVER becomes capacity. A truck's year, make, model and bed
         describe it; they do not measure it, and the copy here says so where a
         person will read it rather than in a caption. */
      var body =
        (p.entered_by
          ? '<p class="sub">Last recorded by ' + esc(p.entered_by) +
            (p.entered_at ? ' on ' + esc(bizDayOf(p.entered_at)) : '') + '.</p>'
          : '<p class="sub">Nothing has been recorded for this truck yet.</p>') +
        '<p class="note-inline"><strong>' + esc(p.strength || 'Unknown — nothing has been recorded.') +
          '</strong></p>' +

        /* 5.0H.81E: NOBODY GUESSES WHAT A TRUCK HOLDS. The owner retired the
           one-tap "ABOUT N JUNIORS" estimate: capacity is the model's arithmetic
           from the measured bed plus what real loads prove. The sheet asks for
           the bed, which is a fact a driver can read off a tape measure. */
        '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--dark btn--sm" data-act="ask-truck" ' +
            'data-driver="' + esc(driverId) + '">WHAT DO I ASK HIM?</button>' +
        '</div>' +

        '<h3>The truck</h3>' +
        '<p class="sub">Whatever the driver told you. Partly filled in is fine — ' +
          'leave anything you do not know blank.</p>' +
        '<div class="row">' +
          fieldHtml('t_year', 'Year', p.year, { inputmode: 'numeric', placeholder: 'e.g. 2015' }) +
          fieldHtml('t_make', 'Make', p.make, { placeholder: 'e.g. Ford' }) +
          fieldHtml('t_model', 'Model', p.model, { placeholder: 'e.g. F-150' }) +
        '</div>' +
        '<div class="row">' +
          fieldHtml('t_trim', 'Trim (if he said)', p.trim, { placeholder: 'e.g. XLT' }) +
          fieldHtml('t_cab', 'Cab', p.cab_style, { placeholder: 'e.g. SuperCrew' }) +
          fieldHtml('t_bed', 'Bed', p.bed_description, { placeholder: "e.g. 6.5' bed" }) +
        '</div>' +
        /* The VIN belongs to this truck. Typed from the driver's photo; the server checks the
           check digit so a misread character is caught. Only the last six show elsewhere. */
        fieldHtml('t_vin', p.has_vin ? 'VIN (on file, ends ' + (p.vin_last6 || '') + '; type to replace)' : 'VIN (from his photo)',
          '', { placeholder: '17 characters', autocapitalize: 'characters' }) +
        '<p class="sub">A VIN identifies the truck. HSF never turns it into a capacity by itself.</p>' +

        '<h3>How much actually fits</h3>' +
        '<p class="sub">This is the part that decides whether a Saturday can be ' +
          'sent. The truck above describes the vehicle; only this measures it.</p>' +

        selectHtml('t_type', 'What kind of truck?', p.truck_type,
          [''].concat(d.vocabulary.truck_type)) +
        selectHtml('t_size', 'Size', p.truck_size, [''].concat(d.vocabulary.truck_size)) +
        selectHtml('t_stack', 'How is it loaded?', p.stacking_method,
          [''].concat(d.vocabulary.stacking_method)) +
        selectHtml('t_cover', 'Covered?', p.cover_method, [''].concat(d.vocabulary.cover_method)) +
        '<div class="row">' +
          fieldHtml('t_len', 'Bed length (in)', p.bed_length_in, { type: 'number', inputmode: 'numeric' }) +
          fieldHtml('t_wid', 'Bed width (in)', p.bed_width_in, { type: 'number', inputmode: 'numeric' }) +
          fieldHtml('t_side', 'Side height (in)', p.side_height_in, { type: 'number', inputmode: 'numeric' }) +
        '</div>' +
        '<p class="sub">Size and dimensions describe the truck. They are never used to ' +
          'work out how much fits — only recorded evidence does that.</p>' +
        '<p class="note-inline"><strong>What HSF plans with: ' +
          esc(p.capacity_display || 'not known yet') + '</strong>' +
          (p.capacity_basis ? '<br><span class="sub">' + esc(p.capacity_basis) + '</span>' : '') +
          '<br><span class="sub">Worked out from the bed measurements and improved by real ' +
          'loads. Nobody types a guess here.</span></p>' +

        /* A VIN-DERIVED ESTIMATE, SAID AS ONE (operator-p0-operability-1). The owner's rule:
           Silas's truck has no measured capacity, and the only acceptable number before a real
           load is one worked out from what the VIN says the truck is, recorded as ESTIMATED and
           never as measured. The server already accepts ESTIMATED with a number and a note (the
           0020 triggers insist on both); this is the first screen that offers it, and it offers
           nothing else: no OBSERVED, no model label. It stays empty unless a VIN is on file or
           typed above, and an empty field leaves what is known exactly as it is. */
        (canEstimate
          ? '<details class="note-inline" id="vinEstimate"' + (isVinEstimate ? ' open' : '') + '>' +
          '<summary><strong>Record a VIN-derived estimate</strong> (estimated, not measured)</summary>' +
          '<p class="sub">Only from what the VIN says the truck is (year, model, box length). It is ' +
            'planned on as an ESTIMATE and labelled so everywhere until a real load confirms it.' +
            (p.has_vin ? '' : ' Type the VIN above first.') + '</p>' +
          '<div class="row">' +
            fieldHtml('t_cap', 'Estimated capacity (Juniors)', (p.capacity_evidence === 'ESTIMATED' ? p.capacity_juniors : ''),
              { type: 'number', inputmode: 'decimal', placeholder: 'e.g. 2.5' }) +
          '</div>' +
          fieldHtml('t_basis', 'What the VIN decodes to, and how you got the number',
            (isVinEstimate ? String(p.evidence_note || '').replace(/^VIN-DERIVED ESTIMATED[^:]*:\s*/i, '') : ''),
            { placeholder: 'e.g. 2014 F-150, 6.5 ft box per the VIN trim; 2.5 Juniors stacked' }) +
          '</details>'
          /* Proven evidence is never written over by a VIN estimate: a real load or a measured bed
             outranks what a VIN says the truck is, so the block is not offered here at all. */
          : '<p class="sub" id="vinEstimateHeld">A real load or a measured bed outranks a VIN-derived estimate, so none is offered for this truck.</p>') +

        '<div class="note-inline"><strong>What is worth asking about a load:</strong>' +
          '<ul>' +
            '<li>the biggest HSF load he has actually carried in it</li>' +
            '<li>how it was loaded — stacked, or thrown in loose</li>' +
            '<li>roughly how many pieces, or which package it was</li>' +
            '<li>whether it felt safe and normal, or like a stretch</li>' +
          '</ul>' +
          'A load he has actually carried is evidence. A number from the ' +
          'manufacturer is not.</div>';

      openSheet({
        title: row.driver_name + '\u2019s truck',
        subtitle: row.ready ? 'On file and usable' : 'Needs capacity evidence',
        okLabel: 'SAVE TRUCK',
        body: body,
        onSave: function () {
          var body = {
            driver_id: driverId,
            /* WHICH TRUCK (operator-p0-operability-1): a driver with two trucks and no id was
               refused by the server ('say which one'); the sheet edits the truck it opened. */
            truck_id: p.truck_id || undefined,
            year: val('t_year') || null, make: val('t_make') || null,
            model: val('t_model') || null, trim: val('t_trim') || null,
            vin: val('t_vin') || undefined,
            cab_style: val('t_cab') || null, bed_description: val('t_bed') || null,
            /* Kept, not wiped: the sheet never showed these, and every save NULLed them. */
            driver_notes: p.driver_notes || null, max_payload_note: p.max_payload_note || null,
            truck_type: val('t_type') || null, truck_size: val('t_size') || null,
            stacking_method: val('t_stack') || null, cover_method: val('t_cover') || null,
            bed_length_in: val('t_len') || null, bed_width_in: val('t_wid') || null,
            side_height_in: val('t_side') || null
            /* No capacity fields unless the estimate below is filled: the server keeps what is
               known (5.0H.81E). */
          };
          var cap = el('t_cap') ? val('t_cap') : '', basis = el('t_basis') ? val('t_basis') : '';
          if (cap !== '' || basis !== '') {
            var vinNow = val('t_vin') || (p.has_vin ? 'on file' : '');
            if (!vinNow) return Promise.reject(new Error('A VIN-derived estimate needs the VIN on file. Type it above first.'));
            if (!(Number(cap) > 0)) return Promise.reject(new Error('Give the estimated capacity in Juniors (a positive number).'));
            if (!basis) return Promise.reject(new Error('Say what the VIN decodes to and how you got the number.'));
            var typed = val('t_vin');
            var ends = typed ? typed.replace(/[\s-]/g, '').slice(-6).toUpperCase() : (p.vin_last6 || '').replace(/^\u2026/, '');
            body.capacity_evidence = 'ESTIMATED';
            body.capacity_juniors = Number(cap);
            body.evidence_note = 'VIN-DERIVED ESTIMATED (VIN ends ' + ends + '): ' + basis;
          }
          return api('/operator/trucks', { method: 'POST', body: body }).then(function (res) {
            toast(res.readiness && res.readiness.ready
              ? (body.capacity_evidence === 'ESTIMATED'
                  ? 'Saved — planned on a VIN-derived ESTIMATE, not a measurement'
                  : 'Saved — this truck can be planned with')
              : 'Saved — capacity is still unknown');
            /* The screen the sheet was opened from is the one that refreshes (operator-p0-operability-1).
               From Drivers & trucks that is the roster; the planner endpoint is not called from here.
               From ROUTES, the whole day's blockers change the moment a truck is recorded, so the
               workspace refreshes rather than waiting for a reload. */
            if (el('rosterBody')) { loadRoster(); return; }
            loadPlan();
            loadBoard();
          });
        }
      });
    }).catch(function (err) { toast('Could not open: ' + err.message); });
  }

  /* THE REPAIR VIEW (5.0H.51, Part 7).
   *
   * Fetches a fresh plan through the explicit door, lays it beside the day that
   * was sent, and shows exactly who moves. Approving it is the ordinary
   * approval path, which writes a new route version the drivers have to accept.
   *
   * WHAT IS DELIBERATELY NOT HERE: any way to end up with a changed day by
   * accident. Closing this sheet changes nothing, and the committed plan is
   * still on the screen underneath it. */
  function openRepair() {
    var date = state.routeDate;
    var committed = state.plan;
    openSheet({ title: 'Change this day', okLabel: null, cancelLabel: 'Leave it as it is',
                body: '<p class="sub">Working out the smallest change…</p>' });
    api('/operator/plan?date=' + encodeURIComponent(date) + '&replan=1').then(function (fresh) {
      if (!fresh || !fresh.plan) {
        return openSheet({ title: 'Change this day', okLabel: null,
          cancelLabel: 'Leave it as it is',
          body: '<p>HSF cannot build a plan for this day right now.</p>' +
            '<p class="sub">' + esc((fresh && fresh.reason) || 'No plan is available.') + '</p>' });
      }
      state.repairEnvelope = fresh;

      /* WHO MOVES. Compared against the day that was sent, by customer, so the
         answer is in names rather than in identifiers. */
      var wasBy = {}, nowBy = {};
      ((committed && committed.assignments) || []).forEach(function (a) {
        (a.stops || []).forEach(function (st) { wasBy[st.order_id] = a.driver_name || a.driver_id; });
      });
      var nameOf = {};
      (fresh.plan.assignments || []).forEach(function (a) {
        (a.stops || []).forEach(function (st) {
          nowBy[st.order_id] = a.driver_name || a.driver_id;
          nameOf[st.order_id] = st.customer_name;
        });
      });
      var moved = [], added = [], dropped = [];
      Object.keys(nowBy).forEach(function (id) {
        if (!wasBy[id]) added.push(nameOf[id] || id);
        else if (wasBy[id] !== nowBy[id]) {
          moved.push({ orderId: id, who: nameOf[id] || id, from: wasBy[id], to: nowBy[id] });
        }
      });
      Object.keys(wasBy).forEach(function (id) { if (!nowBy[id]) dropped.push(id); });

      /* WHO CANNOT BE FITTED AT ALL. A driver dropping out can leave more work
         than the remaining trucks can carry, and the approval correctly refuses
         a partial day. Offering a SEND button that the server will refuse is
         worse than saying so: this states the real choice — find another driver
         or move those customers — and does not pretend there is a one-tap
         answer. */
      var cannotFit = (fresh.plan.unassigned || []).map(function (u) {
        return u.customer_name || u.order_id;
      });

      /* WORK THAT HAS ALREADY HAPPENED CANNOT BE MOVED (Part 7).
       *
       * The server refuses an approval that reassigns a customer somebody has
       * already worked on — PROTECTED_WORK_MOVED — and it is right to. But a
       * screen that offers SEND THE CHANGE and then reports a refusal has
       * wasted the owner's tap and taught them to distrust the button. If the
       * proposal touches finished work, this says so instead of offering it.
       *
       * The deeper fix is a re-plan that pins completed stops to their driver
       * and re-solves only what is left; that is optimizer work and is written
       * up in HSF_KNOWN_DEFECTS.md rather than faked here. */
      var doneAlready = {};
      ((committed && committed.assignments) || []).forEach(function (a) {
        (a.stops || []).forEach(function (st) {
          if (st.status && st.status !== 'PENDING') doneAlready[st.order_id] = a.driver_name || a.driver_id;
        });
      });
      var protectedMoves = moved.filter(function (m) {
        return Object.prototype.hasOwnProperty.call(doneAlready, m.orderId);
      });

      var body = '';
      if (protectedMoves.length) {
        body += '<div class="reread"><strong>This change cannot be sent.</strong> It would ' +
          'move ' + esc(protectedMoves.map(function (m) { return m.who; }).join(', ')) +
          ', and that delivery has already been worked on.</div>' +
          '<p>Finished work stays with the driver who did it. Move the ' +
          'remaining customers by hand on the board, or move them to the next ' +
          'delivery day.</p>' +
          '<p class="sub">Nothing has changed. The day the drivers have is ' +
          'still the day they have.</p>';
        return openSheet({ title: 'Change this day', okLabel: null,
                           cancelLabel: 'Leave it as it is', body: body });
      }
      if (cannotFit.length) {
        body += '<div class="reread"><strong>' + cannotFit.length +
          ' customer(s) will not fit what is left:</strong> ' +
          esc(cannotFit.join(', ')) + '.</div>' +
          '<p>HSF cannot send a day that leaves somebody out. Either another ' +
          'driver takes them, or they move to the next delivery day.</p>' +
          '<p class="sub">Nothing has changed. The day the drivers have is ' +
          'still the day they have.</p>';
        return openSheet({ title: 'Change this day', okLabel: null,
                           cancelLabel: 'Leave it as it is', body: body });
      }
      if (!moved.length && !added.length && !dropped.length) {
        body += '<p><strong>Nobody moves.</strong> The new plan puts the same ' +
          'customers with the same drivers.</p>';
      } else {
        body += '<h3 class="h3">What changes</h3><ul class="tight">';
        moved.forEach(function (m) {
          body += '<li>' + esc(m.who) + ': ' + esc(m.from) + ' → <strong>' + esc(m.to) + '</strong></li>';
        });
        added.forEach(function (w) { body += '<li><strong>' + esc(w) + '</strong> joins the day</li>'; });
        dropped.forEach(function () { /* a stop that left the plan is reported by the server's own refusal */ });
        body += '</ul>';
        if (dropped.length) {
          body += '<p class="reread">' + dropped.length + ' stop(s) are no longer in the plan. ' +
            'Cancel them or put them back before sending.</p>';
        }
      }
      /* THE SAME CHECK THE SEND RUNS (Q3 S4), before the button, each with its fix. */
      var rb = (fresh.send_check && fresh.send_check.blockers) || [];
      if (rb.length) {
        body += '<div class="sendlist sendlist--sheet"><p class="sendlist-h">' + esc(thingsWord(rb.length)) +
          ' before this change can be sent</p><ol class="sendlist-items">' +
          rb.map(function (b, i) { return blockerHtml(b, i, i === 0); }).join('') + '</ol></div>';
      }
      body += '<p class="sub">Deliveries already made stay made. Sending this gives ' +
        'the drivers a new version to accept.</p>' +
        '<button type="button" class="btn ' + (rb.length ? 'btn--quiet' : 'btn--primary') + '" data-act="repair-approve">' +
          'SEND THE CHANGE</button>' +
        '<p class="statusline" id="repairState" hidden></p>';
      openSheet({ title: 'Change this day', okLabel: null,
                  cancelLabel: 'Leave it as it is', body: body });
    }).catch(function (e) {
      openSheet({ title: 'Change this day', okLabel: null,
                  cancelLabel: 'Close',
                  body: '<p>' + esc(String(e && e.message || e)) + '</p>' });
    });
  }

  function approveRepair() {
    var env = state.repairEnvelope;
    if (!env || !env.plan) return;
    var line = el('repairState');
    if (line) { line.hidden = false; line.textContent = 'Sending…'; }
    api('/operator/plan', { method: 'POST', body: {
      date: state.routeDate, action: 'APPROVE_ALL', plan_id: env.plan_id,
      server_plan_token: env.server_plan_token, input_hash: env.input_hash,
      plan_fingerprint: env.plan_fingerprint,
      /* THE PLAN SAYS WHAT IT IS. The server refuses an approval whose declared
         source does not match the artifact it was issued against — which is how
         an optimizer draft cannot be approved as a hand arrangement, and a
         repair cannot be approved as either. */
      source: env.source || 'REPAIR',
      idempotency_key: 'repair_' + state.routeDate + '_' + Date.now(),
      assignments: env.plan.assignments || []
    } }).then(function (r) {
      closeSheet();
      /* One outcome (Q3 S1): the day's own SENT line, version and time, from the server. */
      state.sentResult = null;
      loadPlan();
      loadMap();
    }).catch(function (e) {
      /* A REFUSAL IS AN ANSWER, and the server's refusals carry the reason.
         "This plan cannot be approved as it stands" on its own sends a person
         looking; the problems list says what to fix. */
      if (!line) return;
      line.hidden = false;
      /* THE REASONS ARRIVE UNDER payload.error (owner, 2026-10-03). This read e.problems and
         e.data.problems, which api() never sets, so every refusal showed its headline and no
         reason: the owner could not send a Saturday and could not see why. Each reason is now
         its own line, with what to do about it. */
      var pe = (e && e.payload && e.payload.error) || {};
      var detail = (e && e.problems) || (e && e.data && e.data.problems) || pe.problems ||
        (e && e.payload && e.payload.problems) || null;
      line.textContent = '';
      var head = document.createElement('strong');
      head.textContent = String((e && e.message) || e);
      line.appendChild(head);
      /* Q3 S2: the refusal's blockers, each with the button that fixes it. */
      if (pe.blockers && pe.blockers.length) {
        var ol = document.createElement('ol');
        ol.className = 'sendlist-items';
        ol.innerHTML = pe.blockers.map(function (b, i) { return blockerHtml(b, i, i === 0); }).join('');
        line.appendChild(ol);
        return;
      }
      (detail || []).forEach(function (p) {
        var row = document.createElement('div');
        row.setAttribute('data-preflight-problem', String((p && p.kind) || ''));
        row.textContent = '\u2022 ' + String((p && (p.what || p.message || p.kind)) || p) +
          (p && p.action ? ' FIX: ' + p.action : '');
        line.appendChild(row);
      });
    });
  }

  function loadPlan() {
    /* ONE READ OF THE ONE PLAN (5.0H.81D). The envelope is kept whole — plan
       id, input hash, fingerprint and the server's token are what APPROVE &
       SEND posts back — and every region repaints from it through dayModel().
       The date it was asked for is kept too, so a late answer for another day
       can never paint under this day's heading. */
    var forDate = state.routeDate;
    return api('/operator/plan?date=' + encodeURIComponent(forDate)).then(function (d) {
      if (state.routeDate !== forDate) return null;
      state.planEnvelope = d;
      state.plan = d.plan;
      state.planDate = forDate;
      state.planError = null;
      stampDate('#planRegion', forDate);
      stampDate('#attnRegion', forDate);
      stampDate('#reviewRoutes', forDate);
      paintDay();
      return d;
    }).catch(function (err) {
      if (state.routeDate !== forDate) return { ok: false, error: err };
      /* THE FAILURE STAYS ON SCREEN (campaign finding). This painted the error
         into the plan area — and the roster answering a moment later repainted
         the previous plan over it, so a refresh that failed looked like a
         refresh that worked. Remembered against the day, it is shown above
         whatever plan HSF last gave, until a good answer replaces it. */
      state.planError = { date: forDate, message: err.message };
      var host = el('wsPlan') || el('reviewRoutes');
      if (host && !(state.planEnvelope && state.planDate === forDate)) {
        host.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      } else {
        paintDay();
      }
      /* RESOLVED, NOT RE-THROWN, AND NOT SILENT (5.0H.81B). */
      return { ok: false, error: err };
    });
  }

  /* ONE KEY PER APPROVAL INTENT, AND IT SURVIVES A RELOAD.

     Derived from the exact plan being approved — date plus input hash — so the
     same intent always produces the same key. A lost response, a refresh, a PWA
     reopen or a second tap all reconcile against the original commit instead of
     approving the day twice. It is stored as well as derived, so that even if
     the plan were re-fetched mid-flight the in-flight intent keeps its key. */
  /* A REFUSAL IS CHECKED AGAIN ON THE NEXT TAP (owner, 2026-10-03). The key was the date and the
     input hash alone, and the server replays whatever a key got the first time, so after one refusal
     every later tap on the same plan answered "PREFLIGHT_FAILED" without checking again, even after
     the owner fixed what was wrong. After a definite refusal (the server answered 4xx) the next tap
     carries a new attempt number; a lost answer keeps the same key, so a double tap still cannot
     approve the day twice. The "r2" retires every key sent before this fix. */
  /* THE ATTEMPT NUMBER SURVIVES A RELOAD (send-proof, 2026-10-03). Held only in memory, a reopened
     app started again at attempt 0, so the first tap after the owner fixed the problem and came back
     replayed the old refusal ("NOT approved: PREFLIGHT_FAILED", no reasons): the bug 126280c fixed,
     back for one tap whenever the phone had closed the app in between. Kept beside the approval
     record; memory is the fallback when storage is unavailable. */
  var approveAttempt = {};
  function approvalBaseKey(env) {
    return 'approve:' + env.delivery_date + ':' + String(env.input_hash).slice(0, 32) + ':r2';
  }
  function approvalAttemptOf(b) {
    var n = approveAttempt[b] || 0;
    try { n = Math.max(n, Number(localStorage.getItem('hsf.op.approveAttempt.' + b)) || 0); } catch (e) {}
    return n;
  }
  function approvalKeyFor(env) {
    if (!env || !env.input_hash) return null;
    var b = approvalBaseKey(env);
    return b + ':' + approvalAttemptOf(b);
  }
  function approvalRefused(env) {
    if (!env || !env.input_hash) return;
    var b = approvalBaseKey(env);
    approveAttempt[b] = approvalAttemptOf(b) + 1;
    try { localStorage.setItem('hsf.op.approveAttempt.' + b, String(approveAttempt[b])); } catch (e) {}
  }

  function rememberApproval(key, value) {
    try { localStorage.setItem('hsf.op.approval.' + key, JSON.stringify(value)); } catch (e) {}
  }
  function watchFixSheet() {
    var date = state.routeDate, t0 = Date.now(), seen = false;
    var tick = function () {
      var open = !!document.getElementById('opSheet');
      if (open) seen = true;
      if (seen && !open) {
        if ((state.screen === 'routes' || state.screen === 'saturday') && state.routeDate === date) {
          state.sendRefusal = null;
          refreshDay('a fix was saved');
        }
        return;
      }
      if (!seen && Date.now() - t0 > 10000) return;
      if (Date.now() - t0 > 30 * 60 * 1000) return;
      setTimeout(tick, 400);
    };
    setTimeout(tick, 300);
  }

  function approveAll() {
    var env = state.planEnvelope;
    var date = state.routeDate;
    if (!env || !env.plan || !env.plan.assignments || !env.plan.assignments.length) {
      toast('No plan to approve — open ROUTES again.');
      return;
    }
    if (!env.plan_id || !env.input_hash || !env.server_plan_token || !env.plan_fingerprint) {
      toast('This plan is missing its identity. Refresh ROUTES and try again.');
      return;
    }

    var key = approvalKeyFor(env);

    /* Duplicate taps are prevented while the request is in flight AND after it
       has durably completed — the bar shows SENT from the server, not a button. */
    if (state.approving) return;
    state.approving = { date: date, key: key };
    state.sendNote = null;
    paintDay();

    var body = {
      date: date, action: 'APPROVE_ALL',
      plan_id: env.plan_id,
      input_hash: env.input_hash,
      plan_fingerprint: env.plan_fingerprint,
      /* The token the SERVER issued for this exact plan. Without it the server
         has nothing of its own to compare the assignments against — which was
         the hole in 5.0H.4, where the only "check" compared two fields the
         client controlled. */
      server_plan_token: env.server_plan_token,
      source: env.source || 'OPTIMIZER',
      idempotency_key: key,
      assignments: env.plan.assignments.map(function (a) {
        return { driver_id: a.driver_id, stops: a.stops.map(function (s) { return { order_id: s.order_id }; }) };
      }),
      objective: env.plan.objective, engine: env.plan.engine, notes: env.plan.notes
    };
    rememberApproval(key, { at: new Date().toISOString(), date: date, status: 'SENDING' });

    /* ONE OUTCOME (Q3 S1, defect A34). No toast and no interim "Approved —" line: the bar goes from
       SENDING… to the server's own answer, read back from the plan, and stays there. */
    var settle = function () {
      /* The roster is read at the same moment as the plan, not after it (owner-review-train-3, speed). */
      loadBoard();
      return loadPlan().then(function (d) {
        if (d && d.plan !== undefined) state.sentResult = null;
        state.approving = null;
        if (state.sendRefusal && state.sendRefusal.date === date) state.sendRefusal = null;
        paintDay();
      });
    };

    api('/operator/plan', { method: 'POST', body: body }).then(function (r) {
      rememberApproval(key, { at: new Date().toISOString(), date: date,
        status: 'COMMITTED', plan_version: r.plan_version, commit: r.plan_commit_id });
      state.sendRefusal = null;
      state.sentResult = { date: date, result: r };
      /* The server's own answer is the SENT the bar shows (dayModel reads sentResult), so it is drawn the moment it arrives; the
         plan and the roster are read again behind it rather than before it. */
      state.approving = null;
      paintDay();
      return settle();
    }).catch(function (err) {
      /* The server answered and said no: the next tap is a new attempt, checked again. */
      if (err && err.status >= 400 && err.status < 500) approvalRefused(env);
      var pe = (err && err.payload && err.payload.error) || {};
      var blockers = pe.blockers || [];

      if (err && err.status >= 400 && err.status < 500) {
        /* NOT SENT, WITH WHAT TO FIX (S1, S2). The refusal's own blockers show at once, and the plan
           is read again so the list on screen is the server's current one, not the refusal's. */
        if (blockers.length) {
          state.sendRefusal = { date: date, at: Date.now(), blockers: blockers };
        } else {
          state.sendRefusal = null;
          state.sendNote = { date: date, text: pe.replan_required
            ? 'Not sent: the day changed since this plan was worked out. HSF has worked it out again. Look it over, then send.'
            : 'Not sent: ' + (err.message || 'HSF refused this plan') };
        }
        return settle().then(function () {
          /* The refusal is seen where the owner tapped: the bar is above the tabs; the list is at the top. */
          try { var bar = el('reviewBar'); if (bar) bar.scrollIntoView({ block: 'nearest' }); } catch (e2) { /* courtesy */ }
        });
      }

      /* THE RESPONSE MAY HAVE BEEN LOST AFTER THE SERVER COMMITTED.

         Re-enabling the button here could approve the day a second time. So the
         durable server state is asked first, using the same key — which is
         exactly what the idempotency key is for. A re-checked refusal is
         recorded under the next attempt of the key (`key~1`), so either counts. */
      return api('/operator/plan?date=' + encodeURIComponent(date)).then(function (fresh) {
        var lk = fresh && fresh.last_commit && String(fresh.last_commit.idempotency_key || '');
        var committed = !!lk && (lk === key || lk.indexOf(key + '~') === 0) && fresh.last_commit.status === 'COMMITTED';
        if (!committed) {
          state.sendNote = { date: date, text: 'Not sent: HSF did not answer. Nothing was sent. Try again when you have signal.' };
        }
        return settle();
      }).catch(function () {
        /* THE REPLY WAS LOST AND THE CHECK FAILED TOO: UNKNOWN, NEVER "NOTHING" (operator-silent-failures-1, B4).
           The send may have gone through. Say that, and say the safe next step: the same key cannot approve
           the day twice. It is a note under the bar, like every other word about this send; the bar itself
           stays the server's one durable SENT / NOT SENT (approve-send-truth-4) and is read again on the
           next load, so a send that did land shows SENT there. */
        state.approving = null;
        state.sendNote = { date: date, keep: true,
          text: 'HSF could not confirm whether the day was approved. Tap APPROVE again; it cannot approve twice.' };
        paintDay();
      });
    });
  }


  /* ONE REQUEST PER SELECTED DATE (5.0H.15, Gates 1 and 2).

     This used to be four requests, the first of which was
     `/operator/orders?unassigned=1` — with no date at all. The orders list does
     not filter by date either, so the board could show work from another
     Saturday and could omit the order being looked for once the table grew
     past its 200-row cap.

     One date-scoped request also removes the stale-response race for free: a
     single call for the selected date cannot be overtaken by an older call for
     a different one. The generation counter below is belt and braces for a
     double tap on the date control. */
  var boardGen = 0;

  function loadBoard() {
    var gen = ++boardGen;
    var forDate = state.routeDate;
    return api('/operator/assignment-board?date=' + encodeURIComponent(forDate))
      .then(function (board) {
        if (gen !== boardGen) return null;   /* a newer date already won */
        state.board = board;
        state.boardDate = forDate;
        /* WHICH DAY THE ROSTER IS NOW SHOWING. `forDate`, not
           `state.routeDate`: it describes the day that was asked for. */
        stampDate('#availRegion', forDate);
        paintDay();
        if (state.pendingIntent === 'WHOS_DRIVING') {
          state.pendingIntent = null;
          setTimeout(openAvailabilitySheet, 0);
        }
        return board;
      })
      .catch(function (err) {
        if (gen !== boardGen) return null;
        var host = el('wsAvail');
        if (host) host.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
        /* The board failed to REFRESH. Marked so a caller that has just saved
           something can say so, rather than reporting its own save as lost
           (5.0H.81B). */
        return { ok: false, error: err };
      });
  }

  /* THE TWO-TAP ASSIGNMENT (Gate 2).

     Tap ASSIGN DRIVER on the customer, tap the driver. That is the whole
     normal flow. No selecting an order in one region and hunting for a driver
     card in another, and no "Where on the route?" — the stop goes to the end
     of that driver's day and the ORDER of the day is a separate decision with
     its own EARLIER/LATER controls. */
  /* GATE 5 (5.0H.16): one compact row per driver — CONNECTED, AVAILABILITY,
     TRUCK, ASSIGNMENTS, DEPARTURE READY. The Operator reads one word and taps
     only when it says NOT READY; they should never repeat the checklist that
     the driver already worked through. */
  function loadDriverReadiness(date) {
    api('/operator/readiness?date=' + encodeURIComponent(date))
      .then(function (d) {
        var host = el('readinessBody');
        if (!host) return;
        var rows = d.drivers || [];
        host.innerHTML =
          (rows.length
            /* `rdy`, not `r`. The contract test that forbids rendering a
               stored enum names its few exceptions by the exact expression, and
               `esc(r.status)` was being written by two unrelated screens — this
               one, where the server sends the literal words READY / NOT READY,
               and a revenue pill where it sends AWAITING_CONFIRMATION. One
               allow-list entry excused both, so the rule stopped catching the
               second. A distinct name is all it takes for the exception to mean
               only the thing it was granted for. */
            ? rows.map(function (rdy) {
                return '<div class="card ' + (rdy.ready ? '' : 'card--warn') + '">' +
                  '<div class="card-head"><h3>' + esc(rdy.driver_name) + '</h3>' +
                    '<span class="pill ' + (rdy.ready ? 'pill--ok' : 'pill--warn') + '">' +
                      esc(rdy.status) + '</span>' +
                    (rdy.departed ? '<span class="pill pill--ok">LEFT THE BARN</span>' : '') +
                  '</div>' +
                  '<p class="sub">' + esc(rdy.summary) + '</p>' +
                  (rdy.ready ? ''
                    : '<details><summary>What is missing</summary>' +
                      (rdy.missing || []).map(function (m) {
                        return '<div class="stoprow"><span class="stoprow-main"><b>' +
                          esc(m.label) + '</b><span class="sub">' + esc(m.why || '') +
                          '</span></span></div>';
                      }).join('') +
                      (rdy.problems || []).map(function (pb) {
                        return '<div class="blocker"><strong>' + esc(pb.label) +
                          '</strong><p class="sub">' + esc(pb.note || '') + '</p></div>';
                      }).join('') +
                      '</details>') +
                '</div>';
              }).join('')
            : '<p class="empty">No driver is working ' + esc(d.delivery_date) + ' yet.</p>') +
          /* END OF DAY, EXCEPTION FIRST. A clean Saturday is an empty list. */
          (d.all_returned
            /* NOTHING TO SAY, NO CARD (5.0H.49C). "Property — Everything is back" was
               a card announcing that there was nothing to announce. */
            ? ''
            : '<div class="card card--warn"><h3>Still out</h3>' +
              (d.still_out || []).map(function (c) {
                return '<div class="blocker"><strong>' + esc(c.what) + '</strong>' +
                  '<button type="button" class="btn btn--dark btn--sm" data-act="rdy-returned" ' +
                    'data-driver="' + esc(c.driver_id) + '" data-item="' + esc(c.item_key) + '" ' +
                    'data-date="' + esc(c.delivery_date) + '">MARK RETURNED</button>' +
                '</div>';
              }).join('') + '</div>');
      })
      .catch(function (err) {
        var host = el('readinessBody');
        if (host) host.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      });
  }


  /* The driver sheet: eligible first, each row answering in one line. */
  /* ---------------------------------------------------------------------------
     TAP 2: WHO TAKES THIS CUSTOMER (5.0H.19, Part 3)

     The old sheet listed every driver with four facts each and left Harlan to do
     the comparison. The server now does the comparison — against THIS order —
     and this draws the answer:

       RECOMMENDED       genuinely fits, best first
       OTHER AVAILABLE   eligible, with the consequence stated
       BLOCKED           not eligible, with the reason and the repair

     Blocked drivers stay visible because "why can't I pick Conrad" has an
     answer and the answer is usually a two-minute fix. They are never mixed in
     with valid choices.
     --------------------------------------------------------------------------- */
  /* ---------------------------------------------------------------------------
     WHERE THIS RELOAD HAPPENS (5.0H.49, Parts 15-17, 26)

     The barn is the default and nobody has to come here on an ordinary
     Saturday. This exists for the day Harlan decides to drive the wood out to a
     driver rather than make the driver drive back for it.

     One load, one driver, one day. Choosing somewhere else for load 2 says
     nothing about load 3, about another driver, or about next Saturday.

     THE ANSWER COMES BACK FROM THE PLANNER, NOT FROM HERE. The server re-plans
     the day around the new point with the same scheduler that plans every other
     Saturday, and either returns the revised route or names the customer it
     would make late. This sheet asks the question and shows the answer.
     --------------------------------------------------------------------------- */
  function openReloadSheet(key) {
    var parts = String(key || '').split('|');
    var driverId = parts[0], loadIndex = Number(parts[1]);
    var view = state.plan && state.plan.route_view;
    var drv = view && view.drivers.find(function (d) { return d.driver_id === driverId; });
    var seg = drv && drv.segments.find(function (x) { return x.load_number === loadIndex; });
    if (!seg) return toast('That load is no longer on this day — refresh');

    openSheet({
      /* PLAIN ENGLISH (5.0H.52, Part 34). "Where does load 2 load?" is a
         sentence nobody says out loud. The question Harlan is actually asking is
         where the wood comes from for this load. */
      title: 'Where does load ' + loadIndex + ' come from?',
      subtitle: drv.driver_name + ' · at the load point about ' + (seg.loading_starts || '—'),
      okLabel: null,
      body:
        '<div class="pick">' +
          '<button type="button" class="btn ' +
            (seg.at_home_base ? 'btn--primary' : 'btn--quiet') +
            '" data-reload-barn>THE BARN' +
            (seg.at_home_base ? ' · now' : '') + '</button>' +
        '</div>' +
        '<p class="sub" style="margin-top:14px"><strong>Or you take the wood to them.</strong> ' +
          'The driver stays out and you meet them. You are then the one making sure ' +
          'the wood is there before they are.</p>' +
        '<label class="fld"><span>Where</span>' +
          '<input id="reloadAddr" type="text" autocomplete="off" ' +
            'placeholder="Street and town" value="' +
            esc(seg.at_home_base ? '' : (seg.location || '')) + '"></label>' +
        '<label class="fld"><span>You will have it there by (optional)</span>' +
          '<input id="reloadReady" type="text" autocomplete="off" placeholder="e.g. 11:15"></label>' +
        '<div class="pick"><button type="button" class="btn btn--primary" ' +
          'data-reload-go>USE THIS PLACE</button></div>' +
        '<div id="reloadResult"></div>'
    });

    var send = function (payload) {
      var box = el('reloadResult');
      if (box) box.innerHTML = '<p class="sub">Working the day out again…</p>';
      return api('/operator/reload-point', { method: 'POST', body: payload })
        .then(function (r) {
          if (r.blocked) {
            /* THE DAY SAYS NO, IN PLAIN LANGUAGE, WITH THE CUSTOMER'S NAME.
               And the choice stays open — refusing without offering the way out
               is how a person ends up stuck on a screen. */
            box.innerHTML = '<div class="reread"><strong>' + esc(r.headline) + '</strong>' +
              (r.detail || []).map(function (d) {
                return '<br><span class="sub">' + esc(d) + '</span>'; }).join('') +
              '</div>' +
              '<div class="pick">' +
                /* The refusal above already names the customer who goes late.
                   The button says what you are choosing, not "anyway". */
                '<button type="button" class="btn btn--danger btn--sm" data-reload-force>' +
                  'ACCEPT THAT AND USE IT</button>' +
                '<button type="button" class="btn btn--quiet btn--sm" data-reload-barn>' +
                  'KEEP THE BARN</button>' +
              '</div>';
            return;
          }
          if (r.changed === false) {
            box.innerHTML = '<div class="reread"><strong>' + esc(r.problem || 'That did not work.') +
              '</strong><br><span class="sub">' + esc(r.fix || '') + '</span></div>';
            return;
          }
          closeSheet();
          /* WHO FINDS OUT, AND WHEN. A change the driver has not been told about
             is not a change; it is a surprise waiting at the barn. */
          toast((r.headline || 'Reload moved') +
                ' — the driver’s phone gets it next time it has signal');
          loadPlan(); loadBoard(); loadMap();
        })
        .catch(function (err) {
          if (box) box.innerHTML = '<div class="reread">' + esc(err.message) + '</div>';
        });
    };

    var sheet = el('opSheet');
    if (!sheet) return;
    sheet.addEventListener('click', function (e) {
      var t = e.target.closest && e.target.closest('button');
      if (!t) return;
      if (t.hasAttribute('data-reload-barn')) {
        return send({ date: state.routeDate, driver_id: driverId,
                      load_index: loadIndex, location: 'BARN' });
      }
      var force = t.hasAttribute('data-reload-force');
      if (t.hasAttribute('data-reload-go') || force) {
        var addr = (el('reloadAddr') || {}).value || '';
        if (!String(addr).trim()) return toast('Where should the wood go?');
        return send({ date: state.routeDate, driver_id: driverId, load_index: loadIndex,
                      location: 'ELSEWHERE', address: addr,
                      ready_by: (el('reloadReady') || {}).value || '',
                      confirm: force });
      }
    });
  }


  /* ---------------------------------------------------------------------------
     HSF SUGGESTS THE ORDER; LYLE DECIDES IT (5.0H.79F)

     EARLIER and LATER below still swap two rows on a draft route. They cannot
     do what Lyle asked for, because approving the day rewrites every stop from
     a fresh plan — a Friday reorder would be undone by the approval that sends
     it. MAKE FIRST is stored against the day and the delivery instead, every
     plan honours it, and HSF optimises every other stop around it.

     QUIET BUTTONS ON PURPOSE. A day that needs no changes is read, not
     operated, and the one loud button on this screen is still APPROVE.
     --------------------------------------------------------------------------- */
  function pinnedOrderIds(pl) {
    return (pl && pl.route_pins && pl.route_pins.applied) || [];
  }


  /* ---------------------------------------------------------------------------
     AVAILABILITY IN ONE TAP (5.0H.19, Part 5)

     The real workflow has always been simple: ask the better group, whoever
     answers gets the work, widen if you need more. This is that, not a
     workforce-management product — three big buttons per person, scoped to the
     selected date so changing this Saturday never changes the next one.
     --------------------------------------------------------------------------- */
  function openAvailabilitySheet() {
    var board = state.board;
    if (!board) return toast('Load the day first');
    openSheet({
      title: 'Who is driving ' + satDateWords(board.delivery_date) + '?',
      subtitle: 'One tap each. This changes THIS day only.',
      okLabel: null,
      body: availabilityHtml(board)
    });
  }

  function availabilityHtml(board) {
    var rows = (board.drivers || []).slice().sort(function (a, b) {
      var rank = { YES: 0, NOT_ASKED: 1, NO: 2 };
      var ra = rank[a.availability] === undefined ? 1 : rank[a.availability];
      var rb = rank[b.availability] === undefined ? 1 : rank[b.availability];
      if (ra !== rb) return ra - rb;
      return String(a.driver_name).localeCompare(String(b.driver_name));
    });
    if (!rows.length) return '<p class="empty">No drivers on the roster yet.</p>';

    var pill = function (a) {
      if (a === 'YES') return '<span class="pill pill--ok">CAN DRIVE</span>';
      if (a === 'MAYBE') return '<span class="pill pill--warn">MAYBE</span>';
      if (a === 'NO') return '<span class="pill pill--bad">CAN\u2019T DRIVE</span>';
      if (a === 'PENDING') return '<span class="pill pill--quiet">WAITING FOR ANSWER</span>';
      return '<span class="pill">NOT ASKED</span>';
    };
    var btn = function (d, response, label, cls) {
      /* NOT ASKED is the highlighted answer only when there is genuinely no answer. Before MAYBE
         existed this read "not YES and not NO", which lit NOT ASKED under a driver who had said
         MAYBE — the screen contradicting the record. */
      var on = d.availability === response ||
        (response === 'NOT_ASKED' && d.availability !== 'YES' && d.availability !== 'NO' &&
         d.availability !== 'MAYBE' && d.availability !== 'PENDING');
      return '<button type="button" class="btn btn--sm ' + (on ? cls : 'btn--quiet') + '" ' +
        'data-act="avail-set" data-driver="' + esc(d.driver_id) + '" ' +
        'data-response="' + esc(response) + '">' + esc(label) + '</button>';
    };

    /* WHO IS ACTUALLY IN PLAY, FIRST.

       A roster grows. Rendering every name a business has ever had as three
       big buttons produced an 830-row sheet on a phone — technically correct
       and completely unusable. The people who have answered, or are already
       carrying something, are the list; everybody else is one tap away behind
       a count, which is also the honest way to say "these have not been
       asked". */
    /* ANYBODY WHO CAN ACTUALLY DRIVE IS IN THE LIST (5.0H.81D). The roster used
       to sit on the planning screen with YES beside every eligible driver; now
       that it lives behind UPDATE AVAILABILITY, hiding the eligible drivers
       nobody has asked behind a fold made YES two taps, and past forty names
       impossible. Only people who cannot be planned at all stay folded. */
    /* "Eligible" is false for everybody who has not answered, because not having
       answered is itself one of the board's blockers. What matters here is
       whether they COULD drive if they said yes: nothing stands in the way but
       the answer (or a phone they will connect). Full rerun finding. */
    var couldDrive = function (d) {
      return (d.blockers || []).every(function (b) { return b.kind === 'AVAILABILITY' || b.kind === 'PHONE'; });
    };
    /* THE LIST STAYS A LIST (rerun finding). Everybody who has answered or is
       carrying something is always shown. Drivers nobody has asked who COULD drive
       come next, newest on the roster first — the one being set up this week — and
       the list stops at forty rows so a large roster is still usable; the rest of
       them wait behind the fold with everybody who cannot be planned. */
    var answered = rows.filter(function (d) {
      return d.availability === 'YES' || d.availability === 'NO' || d.assigned_stops > 0;
    });
    var could = rows.filter(function (d) { return answered.indexOf(d) === -1 && couldDrive(d); })
      .sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    var inPlay = answered.concat(could.slice(0, Math.max(0, 40 - answered.length)));
    var rest = rows.filter(function (d) { return inPlay.indexOf(d) === -1; });

    /* WHAT A DRIVER ACTUALLY TOLD HSF, AND WHAT HSF IS ASSUMING (LC1.1).
     *
     * The owner opened this sheet on a phone and found HAS TO BE DONE BY with a native time
     * input and a SAVE TIME button fighting each other for the same row. Two things were wrong
     * and only one of them was the layout.
     *
     * The layout: a flex row with a native time control and a button in it has no good answer on
     * a 320px screen. Vertical space on a phone is cheap and tap accuracy is not, so the fields
     * are stacked full width and the action is its own row underneath.
     *
     * The model: the form could only express an END. A driver who says "I can start after noon"
     * had nowhere to put it, and HSF has always had somewhere to put it — `requested_start` has
     * been read by the planner since the beginning. So there are two fields now, both optional,
     * because those are four different real answers: from only, by only, both, neither.
     *
     * NEITHER IS NOT A BLANK. A missing bound means the planner uses its ordinary operating day,
     * which is an ASSUMPTION and is labelled as one — never written back as though he said it. */
    var hoursFor = function (d) {
      if (d.availability !== 'YES' && d.availability !== 'MAYBE') return '';
      var from = d.available_from || '';
      /* LIMITED HOURS (availability-truth-1). CAN DRIVE is the whole day until somebody says otherwise.
         Two optional fields, behind one fold: when he can start, and when he must leave. A time he must
         leave by is a limit the planner keeps. Nothing is invented: blank means no limit. */
      var by = (d.until_is_hard ? d.available_until : '') || '';
      var said = [];
      if (from) said.push('from ' + from);
      if (by) said.push('must leave by ' + by);
      return '<details class="avl-limited"' + (said.length ? ' open' : '') + '><summary>Limited hours' +
          (said.length ? ': ' + esc(said.join(', ')) : '') + '</summary>' +
        '<div class="avl-hours" data-hours-for="' + esc(d.driver_id) + '" data-answer="' + esc(d.availability) + '">' +
        '<label class="fld"><span>Available from</span>' +
          '<input type="time" data-from-input="' + esc(d.driver_id) + '" value="' + esc(from) + '">' +
        '</label>' +
        '<label class="fld"><span>Must leave by</span>' +
          '<input type="time" data-until-input="' + esc(d.driver_id) + '" value="' + esc(by) + '">' +
        '</label>' +
        '<button type="button" class="btn btn--dark btn--sm avl-save" data-act="avail-hours" ' +
          'data-driver="' + esc(d.driver_id) + '" hidden>SAVE HOURS</button>' +
      '</div></details>';
    };

    var oneRow = function (d) {
      return '<div class="rowcard">' +
        '<div class="rowcard-main"><strong>' + esc(d.driver_name) + '</strong> ' +
          pill(d.availability) +
          (d.availability === 'YES' && !d.available_from && !(d.until_is_hard && d.available_until)
            ? '<div class="sub">All day</div>' : '') +
          /* Only the truck fact somebody has to act on (5.0H.85). */
          (d.capacity_juniors ? '' : '<div class="sub">Truck not measured</div>') +
        '</div>' +
        '<div class="rowcard-actions avl-answers">' +
          btn(d, 'YES', 'CAN DRIVE', 'btn--ok') +
          btn(d, 'NO', 'CAN\u2019T DRIVE', 'btn--danger') +
          btn(d, 'MAYBE', 'MAYBE', 'btn--warn') +
          btn(d, 'NOT_ASKED', 'NOT ASKED', 'btn--dark') +
        '</div>' +
        /* Hours belong to an answer. A driver nobody has asked gets no scheduling controls at
           all — an empty form under every unasked name was most of what made this sheet
           unreadable on a phone. */
        hoursFor(d) +
      '</div>';
    };

    /* FIRST WAVE FIRST, NOBODY ACTIONABLE HIDDEN (5.0H.85).

       When the roster names a first wave, those drivers are the top of the sheet:
       who Lyle asks first. Everybody else keeps the list above, unchanged, under
       them: anybody who has answered or is carrying work, then drivers nobody has
       asked who could drive, newest first. The 5.0H.81D rule stands: a driver who
       could drive is one tap from YES, never behind a fold. (The first cut of
       this pass folded them behind ASK MORE DRIVERS; the release gate caught it.)
       Outreach order only: nothing here decides planning or assignment. */
    var wave = rows.filter(function (d) { return d.preferred_group; });
    if (wave.length) {
      var nonWave = function (list) { return list.filter(function (d) { return !d.preferred_group; }); };
      /* THE LIST STILL STOPS AT FORTY ROWS, first wave included (gate round 1,
         second attempt: the first wave came on top of forty, and the sheet showed
         fifty). The first wave and anybody who has answered are always shown;
         drivers nobody has asked fill the rest, newest first. */
      var inPlayOthers = nonWave(answered).concat(
        nonWave(could).slice(0, Math.max(0, 40 - wave.length - nonWave(answered).length)));
      var restOthers = rows.filter(function (d) { return !d.preferred_group && inPlayOthers.indexOf(d) === -1; });
      return '<h3 class="avl-wave-h">First wave · ask these first</h3>' +
        wave.map(oneRow).join('') +
        '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="outreach-open" data-date="' + esc(board.delivery_date) + '">ASK DRIVERS</button>' +
        '</div>' +
        (inPlayOthers.length
          ? '<h3 class="avl-wave-h">Other drivers</h3>' + inPlayOthers.map(oneRow).join('')
          : '') +
        (restOthers.length
          ? '<details class="blockeddrivers"><summary>EVERYBODY ELSE (' + restOthers.length + ')</summary>' +
              '<p class="sub">These have not been asked about this day.</p>' +
              restOthers.slice(0, 40).map(oneRow).join('') +
              (restOthers.length > 40 ? '<p class="sub">and ' + (restOthers.length - 40) + ' more on the roster</p>' : '') +
            '</details>'
          : '');
    }

    return '<div class="rowcard-actions">' +
        '<button type="button" class="btn btn--dark btn--sm" data-act="outreach-open" data-date="' + esc(board.delivery_date) + '">' +
          'ASK DRIVERS</button>' +
      '</div>' +
      (inPlay.length
        ? inPlay.map(oneRow).join('')
        : '<p class="empty">Nobody has answered about this day yet.</p>') +
      (rest.length
        ? '<details class="blockeddrivers"><summary>EVERYBODY ELSE (' + rest.length +
            ')</summary>' +
          '<p class="sub">These have not been asked about this day.</p>' +
          rest.slice(0, 40).map(oneRow).join('') +
          (rest.length > 40
            ? '<p class="sub">and ' + (rest.length - 40) + ' more on the roster</p>' : '') +
        '</details>'
        : '');
  }


  /* TWO FUNCTIONS WERE CALLED `setAvailability` (found 5.0H.55).
   *
   * One took (driverId, response) and repainted the availability sheet; the
   * other, defined 2,400 lines later, took a button element. JavaScript hoists
   * both and the LAST one wins, so every call to the first was silently
   * running the second with the wrong arguments — no request, no error, no
   * toast, nothing. The button simply did nothing, which is the worst way for a
   * defect to present itself.
   *
   * Both are kept because they serve different screens, and both are now named
   * for what they actually do. */
  /* WHICH TRUCK THIS DRIVER IS BRINGING, ON THIS DAY (5.0H.56 continuation).

     One tap, recorded against the day rather than the driver, because it is a
     fact about Saturday and not a change to who owns what. Tapping the truck
     that is already chosen clears it, which is the same gesture as un-choosing
     anything else on this screen and is how a mistake gets undone without a
     second control.

     The board is reloaded rather than patched in place: the choice changes this
     driver's capacity, which changes loads, reloads and who else can take a
     customer. Repainting only the row he tapped would leave the rest of the
     screen describing a day that no longer exists. */
  function setDayTruck(driverId, truckId) {
    var row = null, board = state.board;
    if (board && board.drivers) {
      for (var i = 0; i < board.drivers.length; i++) {
        if (board.drivers[i].driver_id === driverId) row = board.drivers[i];
      }
    }
    var already = row && row.truck_id === truckId;
    var body = already
      ? { date: state.routeDate, driver_id: driverId, clear: true }
      : { date: state.routeDate, driver_id: driverId, truck_id: truckId };
    return api('/operator/day-truck', { method: 'POST', body: body })
      .then(function (res) {
        /* The truck changes what fits, so the plan is no longer about this day
           either. Everything reloads together, for the same reason the date
           does. */
        refreshDay('a truck was chosen');
        toast(already ? 'Cleared — pick a truck before you plan'
          : (res && res.switched ? 'Recorded — plan the day again' : 'Recorded'));
      })
      .catch(function (err) {
        /* A SWITCH DURING A LIVE DAY NEEDS ONE MORE FACT (5.0H.59, Phase 2A).

           Once the truck has left the barn, changing it is not a choice — there
           is wood in the old truck and customers expecting it. The server
           refuses until somebody says what happened to that wood, because the
           app cannot work it out and guessing either way sends a driver to a
           customer with nothing in the back. */
        var e = err && err.payload && err.payload.error;
        if (e && e.needs_wood_answer) return askAboutTheWood(driverId, truckId, e);
        toast(err.message);
      });
  }

  /* Three answers, and the difference between them matters more than the
     wording: one keeps the customers already loaded for, one starts the truck
     empty, and one refuses to promise anything until a person knows. */
  function askAboutTheWood(driverId, truckId, refusal) {
    var answers = refusal.answers || [];
    state.woodAnswers = answers;
    openSheet({
      title: 'What happened to the wood?',
      subtitle: 'He has already left the barn in the other truck',
      okLabel: 'RECORD THIS',
      focus: '#tw_answer',
      body:
        '<p class="lead">' + esc(refusal.message || '') + '</p>' +
        selectHtml('tw_answer', 'What happened', answers.length ? answers[0].value : 'UNKNOWN',
          answers.map(function (a) { return { value: a.value, label: a.label }; })) +
        '<div class="note-inline" id="tw_means">' +
          (answers.length ? esc(answers[0].means) : '') + '</div>' +
        fieldHtml('tw_note', 'Anything worth writing down (optional)', '',
          { textarea: true, rows: 2 }),
      onSave: function () {
        return api('/operator/day-truck', { method: 'POST', body: {
          date: state.routeDate, driver_id: driverId, truck_id: truckId,
          wood: val('tw_answer') || 'UNKNOWN', note: val('tw_note') || null
        } }).then(function (res) {
          refreshDay('a truck was switched');
          toast((res && res.switched && res.switched.wood === 'UNKNOWN')
            ? 'Recorded — nothing aboard will be promised'
            : 'Recorded — plan the day again');
        });
      }
    });
  }

  function setDriverAvailability(driverId, response) {
    var body = { date: state.routeDate, driver_id: driverId, response: response };
    /* ONE TAP = THE WHOLE DAY. Hours somebody already gave are not wiped by a tap; limiting them is the
       Limited hours fold. */
    var drow = ((state.board && state.board.drivers) || []).find(function (x) { return x.driver_id === driverId; });
    if (response === 'YES' && !(drow && (drow.available_from || (drow.until_is_hard && drow.available_until)))) body.whole_day = true;
    return api('/operator/availability', { method: 'POST', body: body }).then(function () {
      return loadBoard().then(function (board) {
        /* Repaint the open sheet in place so the taps feel instant and the
           list does not jump back to the top. */
        var host = el('sheetBody');
        if (host && board) host.innerHTML = availabilityHtml(board);
        /* And the workspace behind it: the plan changes with who can drive. */
        loadPlan();
        /* The availability TOOL screen, when that is what is open. Repainting
           whichever surface exists is why there is one of these functions
           rather than two. */
        if (el('availBody')) loadAvailability();
      });
    }).catch(function (err) { toast(err.message); });
  }

  /* ASKING DRIVERS IS ONE GROUP TEXT (owner rule 2026-10-11, operator-release-b-1). The older ASK DRIVERS sheet, with its
     own drafted message and COPY THE MESSAGE, is deleted: ASK DRIVERS opens the drivers sheet (openOutreachSheet), which
     holds the two-step group text (the team, then everyone else). */

  /* ---------------------------------------------------------------------------
     WHAT DO I ASK HIM (5.0H.20, Part 7)

     Harlan gets truck information by texting the driver. The app's job is to
     stop him having to remember what to ask for and to type it out again every
     time. It writes the words and copies them; he sends them from his own
     Messages. Nothing is sent from here and the sheet says so — a screen that
     implied it had asked, while the driver never heard anything, would be worse
     than no feature.
     --------------------------------------------------------------------------- */
  function openAskTruckSheet(driverId) {
    var board = state.board;
    var d = board && (board.drivers || []).find(function (x) { return x.driver_id === driverId; });
    var name = d ? String(d.driver_name).split(' ')[0] : 'him';
    var text =
      'Hey ' + name + ' — what year, make and model is your truck, and what bed ' +
      'size does it have? Also: what is the biggest HSF load you have actually ' +
      'carried in it, was it stacked or loose, and did it feel safe and normal? ' +
      'A photo of the bed helps too.';

    openSheet({
      title: 'What to ask ' + (d ? d.driver_name : 'the driver'),
      subtitle: 'Copy this, send it from your own phone',
      okLabel: null,
      body:
        '<textarea class="msgbox" id="askTruckText" rows="5">' + esc(text) + '</textarea>' +
        '<button type="button" class="btn btn--primary" data-act="copy-ask-truck">' +
          'COPY THE MESSAGE</button>' +
        '<div class="reread"><strong>Nothing is sent from here.</strong> This app ' +
          'does not send messages. Copy the words, send them yourself, then type ' +
          'the answers into the truck screen.</div>' +
        '<p class="sub">The load he has actually carried is what HSF can plan on. ' +
          'The year and model describe the truck — they never become a capacity ' +
          'on their own.</p>'
    });
  }


  /* TWO DEAD PAINTERS, REMOVED (5.0H.56 continuation, Item 1).

     `paintUnassigned` and `paintBoard` drew into `#unassigned` and `#board` —
     the two cards inside the day screen's disclosure that said "Loading…"
     forever. Nothing called either one: `paintUnassigned`'s only caller was
     itself, from its own click handler, and `paintBoard` had no caller at all.
     The live day screen is painted by `loadBoard` into `unassignedBody`,
     `saturdayBody`, `byDriverBody` and `whoDrives`.

     They are deleted rather than repaired because the cards above the
     disclosure already show unassigned orders and the day by driver, and
     because `paintBoard` did `el('board').innerHTML` with no null guard — a
     crash waiting for whoever wired it back up. The two-tap assign flow they
     implemented lives on in the assignment board; nothing else in this file
     produces `data-assign`, `data-move`, or a selectable order card. */

  /* THREE DEAD FUNCTIONS, REMOVED (5.0H.81C) — and one of them was breaking a
     live control every time it was tapped.

     A SECOND `moveStop` LIVED HERE. It took `(detail, from, to)` — a route
     object and two array positions — and belonged to the two-tap manual
     assign flow whose painters were deleted earlier (see the note above).
     Nothing called it. But function declarations hoist, and the LAST one in a
     scope wins, so it silently replaced the `moveStop(stopId, direction)` that
     EARLIER and LATER actually call. Every tap passed a stop id where a route
     object was expected, walked through a guard that compares a string to a
     number ('EARLIER' < 0 is false, and so is 'EARLIER' >= 0), and died on
     `detail.route.id` with "Cannot read properties of undefined". No toast, no
     change, no complaint — and the sentence ASSIGN shows on success has been
     telling the Operator to "change the order with EARLIER and LATER" the
     whole time.

     `assignSelected` and `finishAssign` went with it. They read a selected
     order id off the state object, which nothing has set since the selectable
     order cards were removed; the two-tap assign they implemented lives in the
     driver sheet.

     The rule this cost us: a file this size cannot be trusted to have one
     definition of anything. `tests/backend/one-definition.test.mjs` checks for
     duplicate declarations outright.

     5.0H.81D then retired the live `moveStop` too: EARLIER and LATER swapped
     DRAFT rows that approval overwrote. A reorder is now a decision recorded
     through /operator/route-pins — see `decide()`. */

  /* ---------- stubs ---------- */

  function btnHtml(label, act, id, cls) {
    return '<button type="button" class="btn ' + (cls || '') + '" data-act="' + act +
      '" data-id="' + esc(id) + '">' + esc(label) + '</button>';
  }

  /* 5.0D — accidental-click hardening, applied to EVERY delegated action rather
     than to the ones someone remembered.

       * a repeat of the same tap inside 350ms is dropped outright (fat fingers,
         a shaky hand in a truck, a double-tap-to-zoom that lands twice),
       * the button that was tapped is disabled while the work is in flight, so
         a second approval or a second reconciliation cannot be fired,
       * server-mutating actions are refused outright while offline instead of
         appearing to work.

     Actions that only open a dialog stay instant — a confirmation on every
     harmless tap is how people learn to tap through confirmations. */
  var lastOpTap = { key: '', at: 0 };
  var READ_ONLY_ACTS = {
    /* The task menu's own arming and cancelling only change what the menu shows (notify-deeplink-1). */
    'task-arm': 1, 'task-cancel': 1, 'alert-note-ok': 1, 'view-all-toggle': 1,
    /* Reading what this phone is doing with its own screen needs no network, and
       neither does copying a message that is already on the screen. */
    'copy-display': 1, 'distance-copy': 1, 'nopkg-copy': 1, 'nopkg-sms': 1, 'fee-copy': 1, 'day-packet': 1, 'dp-copy': 1, 'fee-sms': 1, 'fee-chip': 1, 'fee-orders': 1, 'fee-econ-window': 1, ack: 1, 'pair-driver': 1, 'lock-now': 1,
    /* SAT-CREW: opening the crew control is only looking. */
    'crew-toggle': 1,
    /* customer-messaging-1: opening a row, copying its words, or going to its day is only looking. */
    'msgq-expand': 1, 'msgq-copy': 1, 'msgq-all': 1, 'msgq-day': 1,
    /* day-after-1: opening the texting sheet, the skip box, VIEW ALL, or the sheet itself only looks; the actions that
       record something (I SENT IT, SNOOZE, the issue, the review answers, SKIP IT) keep the double-tap guard. */
    'da-text': 1, 'da-skip': 1, 'da-skip-back': 1, 'da-viewall': 1, 'dayafter-open': 1,
    /* 5.0H.120.7: opening the waiting box rows, a follow-up, the move-to-a-day sheet or its Google Voice step only looks; the actions that
       record something (I SENT IT, the answers, ANOTHER WAY) keep the double-tap guard. */
    'wait-more': 1, 'wait-filter': 1, 'wait-follow': 1, 'wait-answer': 1, 'wait-copy': 1, 'wait-gv': 1, 'newday-open': 1, 'newday-copy': 1, 'newday-gv': 1 };

  /* THE ACTION DISPATCHER LISTENS WHERE THE BUTTONS ACTUALLY ARE (5.0H.19).

     This was bound to `#main`. Sheets are appended to `document.body`, so every
     `data-act` button inside a sheet — including the driver a person taps to
     assign a customer — was outside the only listener in the app and did
     nothing at all. Together with an undefined `closeSheet()` and a
     `unassignedBody` host that no screen contained, that is three independent
     reasons the two-tap assignment of 5.0H.15 could not have worked in a
     browser, and none of them were visible to a test that called the endpoint.

     Bound to `document` now, which is where a delegated handler for a UI with
     overlays belongs. The behaviour for anything inside `#main` is unchanged. */
  /* A FIELD THAT ONLY EXISTS WHEN IT MEANS SOMETHING (CL1.1). The amount box appears when the
     answer to "what should the customer pay" is an amount, and not before. A select fires
     `change`, never `click`, so it needs its own delegation. */
  document.addEventListener('change', function (e) {
    var sel = e.target;
    if (!sel || sel.id !== 'recPrice') return;
    var row = document.getElementById('recAmountRow');
    if (row) row.hidden = sel.value !== 'CUSTOM_PRICE';
  });

  /* SAVE APPEARS WHEN THERE IS SOMETHING TO SAVE (LC1.1).
   *
   * A permanent SAVE on every driver card invites a tap that writes nothing and reads as though
   * it wrote something. The button is hidden until a field on that card actually changes, so the
   * card is quiet while Lyle is reading it and offers exactly one action once he has typed. */
  function availDirty(driverId) {
    if (!driverId) return;
    var save = document.querySelector('[data-act="avail-hours"][data-driver="' + driverId + '"]');
    if (save) save.hidden = false;
  }

  /* A native time control fires `input` as it is filled and `change` when it settles; a phone
     picker does not reliably send both, so both are listened for. */
  ['input', 'change'].forEach(function (evt) {
    document.addEventListener(evt, function (e) {
      var f = e.target;
      if (!f || !f.getAttribute) return;
      var who = f.getAttribute('data-from-input') || f.getAttribute('data-until-input') ||
        f.getAttribute('data-hard-input');
      if (who) availDirty(who);
    });
  });

  /* THE WHOLE CARD IS THE WAY IN (today-focus-1). On TODAY a tap anywhere on a card that is not
     itself a control (the headline, the sentence under it) does what its main button does. The
     owner's words: "Sometimes the main thing on Today, you can't click it." */
  document.addEventListener('click', function (e) {
    var tg = e.target;
    if (!tg || !tg.closest || state.screen !== 'today') return;
    if (tg.closest('[data-act], button, a, input, select, textarea, summary, label, .riskmsg')) return;
    var card = tg.closest('#main .exc, #main .card--cycle');
    if (!card) return;
    var main = card.querySelector('[data-main="1"]') || (card.matches('.card--cycle') ? card.querySelector('.btn--big[data-act]') : null);
    /* ONLY A BUTTON THAT OPENS SOMETHING IS PRESSED FOR HIM (the notification-landing rule): a card
       whose main button approves, copies, sends, revokes or records is read and left for his own tap. */
    var act = main ? main.getAttribute('data-act') : '';
    var opens = FOCUS_OPENS[act] || TAP_ALSO_OPENS[act];
    if (main && opens && main.closest('.exc, .card--cycle') === card) main.click();
  });
  var TAP_ALSO_OPENS = { 'repair-settle': 1, 'msg-open': 1, 'pair-driver': 1, 'roster-open': 1, 'dayafter-open': 1, 'dm-hours': 1,
    'go-labor-end': 1, 'preflight-retry': 1,
    /* The day card's customer-texts button (Bray's since owner rule 2026-10-11) opens the review sheet of the day's texts and sends nothing,
       like msg-open: tapping the card is the way in. */
    'texts-open': 1 };

  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-act]');
    if (!t) return;
    /* Only this app's own surfaces: main, and any sheet or panel it opened. */
    if (!t.closest('#main, #alertNote, #opSheet, .float-panel, .sheet-backdrop')) return;
    var act = t.getAttribute('data-act');
    var id = t.getAttribute('data-id');

    /* The double-tap guard is per CONTROL. Answer buttons carry the driver in data-driver, not data-id, so two different
       drivers' answers tapped within 350 ms used to share one key and the second tap was silently dropped. */
    var key = act + '|' + (id || t.getAttribute('data-driver') || '');
    var now = Date.now();
    if (key === lastOpTap.key && now - lastOpTap.at < 350) { e.preventDefault(); return; }
    lastOpTap = { key: key, at: now };

    if (!READ_ONLY_ACTS[act] && state.online === false) {
      toast('OFFLINE — nothing was sent. Try again when you are back.');
      return;
    }
    /* A FIX OPENED FROM THE SEND (Q3 S2) brings the owner back to the same day, read again, the
       moment its sheet closes: the blocker he fixed is gone because the server says so. */
    if (t.hasAttribute('data-send-fix')) watchFixSheet();
    if (act === 'send-see-all') {
      var sp = el('sendPanel'); if (sp) sp.scrollIntoView({ block: 'start' }); return;
    }
    if (act === 'send-replan') { state.sendRefusal = null; state.sendNote = null; refreshDay('REPLAN'); return; }
    if (act === 'send-from-now') { state.sendRefusal = null; return crewPost({ starts_from: 'NOW' }); }
    if (act === 'review-stop') {
      state.dayView = 'review'; state.editRoute = false; state.openStop = id || null; state.lastEdit = null;
      render();
      setTimeout(function () {
        var n = id && document.querySelector('[data-stop="' + String(id).replace(/"/g, '') + '"]');
        if (n) n.scrollIntoView({ block: 'center' });
      }, 60);
      return;
    }
    /* CERTIFICATION IS A STUB ON THIS BASE (Q3): training lives on Drivers & trucks today; the
       driver-certification-2 training screen replaces this when it is integrated. */
    if (act === 'open-training') { state.screen = 'more:drivers'; render(); return; }

    if (t.tagName === 'BUTTON' && !t.disabled && !READ_ONLY_ACTS[act]) {
      t.disabled = true;
      setTimeout(function () { try { t.disabled = false; } catch (err) {} }, 900);
    }

    /* THE SHARED CUSTOMER-MESSAGE QUEUE (customer-messaging-1). */
    if (act.indexOf('msgq-') === 0 && msgqAction(act, t)) return;
    if ((act.indexOf('wait-') === 0 || act.indexOf('newday-') === 0) && waitAction(act, t)) return;
    if (act === 'more-open' && id === 'messages') { openMessages(''); return; }

    if (act === 'correction-decide') {
      /* APPROVE applies the one correction transaction exactly once on the
         server; REJECT changes nothing but the proposal. Either way the card
         closes itself on the next read. */
      var decision = t.getAttribute('data-decision') === 'REJECT' ? 'REJECT' : 'APPROVE';
      return api('/operator/correction-proposals', { method: 'POST',
        body: { proposal_id: id, decision: decision } })
        .then(function (r) {
          toast(correctionDecisionWords(decision, r));
          if (state.screen === 'today') renderToday();
        })
        .catch(function (e) { toast('Could not record that: ' + e.message); });
    }
    if (act === 'preflight-retry') { renderToday({ quiet: true }); return; }
    if (act === 'dayafter-open' || act.indexOf('da-') === 0) { if (dayAfterAction(act, t)) return; }
    if (act === 'messages-open') { openMessages(t.getAttribute('data-filter') || ''); return; }

    if (act === 'followup-outcome') {
      /* WHAT THE CUSTOMER SAID BACK. CUSTOMER HAS AN ISSUE opens a SERVICE RECOVERY, the record that means
         HSF owes this customer something, with its money treatment UNRESOLVED because what HSF owes them is a
         decision a person makes. It is one case, it ranks above the routine texts on TODAY, and it hides that
         customer's review request until somebody resolves it. Every answer settles the check-in. */
      var outcome = t.getAttribute('data-outcome') || '';
      return api('/operator/comms', { method: 'POST',
        body: { order_id: id, outcome: outcome } })
        .then(function () {
          toast(outcome === 'PROBLEM' ? 'Recorded. It is on TODAY as something to fix' : 'Recorded');
          if (document.getElementById('opSheet')) closeSheet();
          if (state.screen === 'today') renderToday();
          if (state.screen === 'messages') loadMessages();
        })
        .catch(function (err) { toast('Could not record that: ' + err.message); });
    }
    if (act === 'day-review') return dayCloseoutSheet(t.getAttribute('data-date') || '', t.getAttribute('data-step') || null);
    if (act === 'cash-confirm') return cashHandoverConfirm(t.getAttribute('data-driver'), t.getAttribute('data-date'));
    if (act === 'cash-different') return cashHandoverDifferent(t.getAttribute('data-driver'), t.getAttribute('data-date'), t.getAttribute('data-first') || 'him');
    if (/^co-/.test(act) && coAct(act, t)) return;
    if (act === 'distance-open') return openDistanceSheet(id);
    if (act === 'fee-text-open') return openFeeTextSheet(id);
    if (act === 'fee-outcome') return recordFeeOutcome(id, t.getAttribute('data-outcome'));
    if (act === 'nopkg-copy' || act === 'nopkg-sms') return noPackageSend(id, act === 'nopkg-sms');
    if (act === 'fee-copy') return feeCopy();
    if (act === 'fee-sms') return feeSms();
    if (act === 'fee-different') return openFeeDifferentSheet(id);
    if (act === 'fee-old-sheet') { closeSheet(); return openDistanceSheet(id); }
    if (act === 'fee-econ-window') { state.feeEconWindow = id; return loadFeeEconomics(); }
    if (act === 'fee-orders') { state.screen = 'orders'; render(); window.scrollTo(0, 0); return; }
    if (act === 'fee-chip') {
      state.orderFeeView = state.orderFeeView === id ? null : id;
      paintFeeChips(); paintOrders(); return;
    }
    if (act === 'outreach-open') return openOutreachSheet(t.getAttribute('data-date'));
    if (act === 'outreach-group-text') {
      /* ONE GROUP TEXT: the numbers first (COPY NUMBERS), then the message (COPY MESSAGE & OPEN GOOGLE VOICE), in the
         same two-step sheet every customer text uses. Opening it records NOTHING; I SENT IT is separate. */
      var gscope = t.getAttribute('data-scope') === 'EVERYONE' ? 'EVERYONE' : 'TEAM';
      var gr = ((state.outreach || {}).group_round || {})[gscope.toLowerCase()];
      if (!gr || !(gr.recipients || []).length) return;
      var nums = gr.recipients.filter(function (r) { return r.phone; }).map(function (r) {
        var dg = String(r.phone).replace(/\D/g, ''); if (dg.length === 11 && dg.charAt(0) === '1') dg = dg.slice(1);
        return { name: r.name, digits: dg, words: phoneWords(r.phone) };
      });
      return textInGoogleVoice(gr.message, null, gscope === 'TEAM' ? 'The team' : 'Everyone else', { numbers: nums });
    }
    if (act === 'outreach-group-sent') {
      return outreachPost({ date: t.getAttribute('data-date'), action: 'group_sent', scope: t.getAttribute('data-scope') })
        .then(function (r) { toast('Recorded as sent to ' + r.recipients + (r.recipients === 1 ? ' driver' : ' drivers')); return refreshOutreachSheet(); })
        .catch(function (e) { toast('Could not record that: ' + e.message); });
    }
    if (act === 'outreach-answer') {
      var body = { date: t.getAttribute('data-date'), driver_id: id, action: 'answer', answer: t.getAttribute('data-answer'), stated: true };
      /* Lit at once, on the tap; put back if the server says no. The server's answer repaints the card either way. */
      var ansGroup = t.closest('.dro-answers');
      var ansBefore = ansGroup ? [].slice.call(ansGroup.querySelectorAll('.ans-btn')).map(function (b) { return b.classList.contains('is-on'); }) : [];
      if (ansGroup) [].forEach.call(ansGroup.querySelectorAll('.ans-btn'), function (b) { b.classList.toggle('is-on', b === t); });
      return outreachPost(body).then(function (r) {
        toast(r.status === 'WORK_CONFIRMED' ? 'Work confirmed' : 'Saved as: ' + (r.saved_as || (r.answer === 'NO' ? 'CAN\u2019T DRIVE' : (r.answer === 'MAYBE' ? 'MAYBE' : 'CAN DRIVE'))));
        return refreshOutreachSheet();
      }).catch(function (e) {
        if (ansGroup) [].forEach.call(ansGroup.querySelectorAll('.ans-btn'), function (b, i) { b.classList.toggle('is-on', !!ansBefore[i]); });
        toast('Could not record that: ' + e.message);
      });
    }
    if (act === 'outreach-choose') {
      return outreachPost({ date: t.getAttribute('data-date'), action: 'choose', option: t.getAttribute('data-option') })
        .then(function () { toast('Plan chosen. Ask the drivers in the group text above.'); return refreshOutreachSheet(); })
        .catch(function (e) { toast('Could not choose that: ' + e.message); });
    }
    if (act === 'outreach-release') {
      if (!window.confirm('He accepted this work. Release him? HSF will write the text; you send it.')) return;
      return outreachPost({ date: t.getAttribute('data-date'), driver_id: id, action: 'withdraw', confirm_release: true })
        .then(function (r) { if (r.release_text) copyText(r.release_text, 'Released — the text is copied, send it to him'); return refreshOutreachSheet(); })
        .catch(function (e) { toast('Could not release: ' + e.message); });
    }
    if (act === 'risk-copy') {
      var riskBox = document.getElementById('riskmsg_' + id);
      var selectRisk = function () {
        try { var r = document.createRange(); r.selectNodeContents(riskBox);
              var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); } catch (e) { /* nothing */ }
        toast('Select it and copy by hand');
      };
      if (riskBox && navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(riskBox.textContent).then(
          function () { toast('Copied — send it from your phone'); }, selectRisk);
      }
      if (riskBox) selectRisk();
      return;
    }
    /* I SENT IT — the running-late text (CL1). Recorded against what the customer was told (the
       level and the time quoted), so the same state never asks again and a materially later time
       does. HSF sends nothing. */
    if (act === 'risk-sent') {
      var orderId = t.getAttribute('data-order');
      if (!orderId) { toast('That one has no order to record against.'); return; }
      var estimate = t.getAttribute('data-estimate');
      return api('/operator/comms', { method: 'POST', body: {
        order_id: orderId, route_stop_id: id, type: 'CUSTOMER_UPDATE_SENT', confirm_sent: true,
        level: t.getAttribute('data-level'),
        estimate_min: estimate ? Number(estimate) : null
      } }).then(function (r) {
        toast(r && r.recorded && r.recorded.already ? 'Already recorded.' : 'Recorded — they have been told.');
        renderToday();
      }).catch(function () { toast('That did not save.'); });
    }
    if (act === 'go-activity') { state.screen = 'activity'; render(); return; }
    if (act === 'alert-note-ok') { state.alertNote = null; paintAlertNote(); return; }
    if (act === 'task-arm') {
      /* RESOLVE and DON'T ASK AGAIN take a second, deliberate tap. */
      var menu = t.closest('.taskmenu-body');
      var what = t.getAttribute('data-do');
      if (menu) menu.innerHTML = '<p class="sub">' + (what === 'task-dont'
        ? 'Close this and never raise this one again? Other customers, other days and other kinds are not affected.'
        : 'Close this? It is marked done by you, now. HSF does not claim anything else changed.') + '</p>' +
        '<div class="rowcard-actions"><button type="button" class="btn btn--primary" data-act="' + what + '" data-task="' +
        esc(t.getAttribute('data-task')) + '">YES, ' + (what === 'task-dont' ? 'DON\u2019T ASK AGAIN' : 'CLOSE IT') + '</button>' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="task-cancel">CANCEL</button></div>';
      return;
    }
    if (act === 'view-all-toggle') { state.todayViewAll = !state.todayViewAll; renderToday(); return; }
    if (act === 'task-cancel') { var tm = t.closest('.taskmenu'); if (tm) tm.open = false; return; }
    if (act === 'task-snooze' || act === 'task-resolve' || act === 'task-dont') return taskActionRun(act, t);
    /* NOW (ops-lane-1): from TODAY's ON THE ROAD line, the day view, a driver's card. */
    if (act === 'go-now') {
      var gnd = t.getAttribute('data-date');
      state.nowDate = gnd && gnd !== HSFBusinessDate.today() ? gnd : null;
      state.nowDriver = null; state.screen = 'now'; render(); window.scrollTo(0, 0); return;
    }
    if (act === 'now-driver') { state.nowDriver = id; render(); window.scrollTo(0, 0); return; }
    if (act === 'now-back') { state.nowDriver = null; render(); window.scrollTo(0, 0); return; }
    if (act === 'now-refresh') { loadNow(); return; }
    /* REORDER TEXTS DUE: TODAY's card opens the reorder rows of the shared customer-message queue
       (owner bug 2026-10-06: never ORDERS, which shows active orders only). */
    if (act === 'go-reorders') { openMessages('REORDER'); return; }
    if (act === 'activity-open') {
      /* A ROW OPENS ITS OWN ALERT'S PLACE (notify-deeplink-1): the same address its push carries. */
      var rowUrl = String(t.getAttribute('data-url') || '');
      var rowAt = rowUrl.indexOf('#');
      var rowTarget = rowAt >= 0 ? parseDeepLink(rowUrl.slice(rowAt)) : null;
      if (rowTarget) { openAlertTarget(rowTarget); render(); return; }
      var where = String(t.getAttribute('data-screen') || 'today');
      if (/^day:\d{4}-\d{2}-\d{2}$/.test(where)) { adoptRouteDate(where.slice(4)); state.screen = 'routes'; }
      else if (where === 'reorders') { state.screen = 'messages'; state.msgFilter = 'REORDER'; state.msgLand = 'REORDER'; }
      else if (where === 'messages') { state.screen = 'messages'; state.msgFilter = ''; }
      else state.screen = ['orders', 'money', 'today'].indexOf(where) !== -1 ? where : 'today';
      render(); return;
    }
    if (act === 'distance-copy') {
      var msgBox = document.getElementById('dq_msg');
      if (msgBox && navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(msgBox.value).then(
          function () { toast('Copied — send it to them'); },
          function () { msgBox.select(); toast('Select it and copy by hand'); });
      }
      if (msgBox) { msgBox.select(); toast('Select it and copy by hand'); }
      return;
    }
    /* THE DAY CARD'S OWN TAPS (OS1-C). */
    if (act === 'cycle-phones') {
      /* The Driver phones card, on the driver's own row when the card names him
         (operator-dead-ends-1). It lists the Saturday on the day card; a card about another day,
         or a screen without that list, opens that day instead of saying nothing. */
      var pcard = document.querySelector('.card--phones');
      /* The phones card now lives behind Recent changes (today-focus-1): open every closed fold around it. */
      for (var pf = pcard && pcard.closest('details'); pf; pf = pf.parentElement && pf.parentElement.closest('details')) pf.open = true;
      var pdrv = t.getAttribute('data-driver');
      var prow = null;
      if (pcard && pdrv) {
        Array.prototype.some.call(pcard.querySelectorAll('.prow[data-driver-id]'), function (r) {
          if (r.getAttribute('data-driver-id') === pdrv) { prow = r; return true; }
          return false;
        });
      }
      var pwhen = isoOf(t.getAttribute('data-date'));
      var phonesDay = state.todayData && state.todayData.saturday && state.todayData.saturday.date;
      if (pcard && pcard.scrollIntoView && (!pwhen || !phonesDay || pwhen === phonesDay)) {
        if (prow) { prow.classList.add('prow--focus'); prow.setAttribute('data-landed', '1'); }
        (prow || pcard).scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (pwhen) { adoptRouteDate(pwhen); if (overlayOpen()) closeSheet(); state.screen = 'routes'; render(); return; }
      toast('Each driver’s phone is listed under the day.');
      return;
    }
    /* A DRIVER'S RECORD ON DRIVERS & TRUCKS (operator-dead-ends-1): the roster opens with his row
       outlined, where TRAINED / NEEDS TRAINING, PAIR PHONE and the truck are. */
    if (act === 'roster-open') {
      state.rosterFocus = id || null;
      if (overlayOpen()) closeSheet();
      state.screen = 'more:drivers'; render(); return;
    }
    if (act === 'copy-display') {
      var txt = displayInfoText();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(txt).then(
          function () { toast('Copied — paste it into a message'); },
          function () { toast('Could not copy. Read it off the screen instead.'); });
      }
      toast('Copying is not available here. Read it off the screen instead.');
      return;
    }
    if (act === 'defer-move') return deferCustomers(t);
    if (act === 'defer-review') return toast(
      'The plan below shows everyone who fits. Nothing has moved yet.');
    if (act === 'ack') return openAck(id);
    if (act === 'daybefore') return sendDayBefore(id, t);
    if (act === 'money') return moneyAction(t);
    if (act === 'resolve') return resolveProblem(id);
    if (act === 'approve-all') {
      /* With an estimated matrix the stop order is not road-aware, so approval
         requires the Operator to say they have actually looked at it. */
      var check = el('orderChecked');
      if (check && !check.checked) {
        toast('Read the stop order first, then tick the box — the order is not map-checked.');
        return;
      }
      return openConfirm({
        title: 'Approve and send all routes?',
        body: 'Every driver on this plan gets their route. Approving again later creates a new version they must accept.',
        confirmLabel: 'YES, SEND THEM'
      }, approveAll);
    }
    if (act === 'avail') return setDriverAvailability(t.getAttribute('data-id'),
                                                     t.getAttribute('data-resp'));
    if (act === 'pair-driver') return pairDriver(id);
    if (act === 'revoke-driver-dev') {
      return openConfirm({
        title: 'Revoke this phone?',
        body: 'That phone loses access immediately. To come back, the driver taps their name again.',
        confirmLabel: 'YES, REVOKE IT',
        danger: true
      }, function () {
        /* THROUGH api(), SO A REFUSAL IS A REFUSAL (port of 4ae1177, OS1). A bare fetch
           resolves on a 403 or a 500 too, and this said "Phone revoked" about a phone that still
           had access: a lost phone that looks revoked and is not. */
        return api('/operator/driver-devices?id=' + encodeURIComponent(id), { method: 'DELETE' })
          .then(function () {
            toast('Phone revoked');
            if (state.screen === 'today') renderToday(); else loadDevices();
          })
          .catch(function (err) { toast('Not revoked: ' + err.message + '. That phone still has access.'); });
      });
    }
    if (act === 'revoke-dev') {
      return openConfirm({
        title: 'Revoke this device?',
        body: 'That phone loses access immediately. To come back it asks for access again and you approve it.',
        confirmLabel: 'YES, REVOKE IT',
        danger: true
      }, function () {
        return api('/operator/enroll?id=' + encodeURIComponent(id), { method: 'DELETE' })
          .then(function () { toast('Device revoked'); loadDevices(); })
          .catch(function (err) { toast('Not revoked: ' + err.message + '. That device still has access.'); });
      });
    }
    /* Record that a supervised delivery went well. Deliberately does NOT change
       training status — that is the Operator's call, made below. */
    if (act === 'train-note') {
      return api('/operator/roster', { method: 'POST', body: { driver_id: id, training_result: 'PASS', note: 'Supervised delivery went well' } })
        .then(function () { toast('Recorded — status unchanged'); loadRoster(); })
        .catch(function (err) { toast('Failed: ' + err.message); });
    }

    if (act === 'pair-approve' || act === 'pair-deny') {
      /* OPERATOR is the only kind that still has cards; the DRIVER default was
         left over from when a driver's phone needed approving. */
      var kind = t.getAttribute('data-kind') || 'OPERATOR';
      var approving = act === 'pair-approve';
      /* The card already names who is asking, so approving is one tap. Denying
         is the one that needs a beat of thought. */
      var go = function (extra) {
        return api('/operator/pair-requests', {
          method: 'POST',
          body: Object.assign({ request_id: id, kind: kind, action: approving ? 'APPROVE' : 'DENY' }, extra || {})
        }).then(function (res) {
          toast(res.status === 'APPROVED'
            ? 'Approved — that phone will finish setting itself up'
            : 'Denied');
          renderToday();
        }).catch(function (err) {
          /* Approving a second phone as yourself is allowed, but only on purpose. */
          if (err.payload && err.payload.error && err.payload.error.code === 'CONFIRM_SELF') {
            openConfirm({
              title: 'Approve a second phone as you?',
              body: err.payload.error.message,
              confirmLabel: 'YES, THAT IS ME',
              danger: true
            }, function () { return go({ confirm_self: true }); });
            return;
          }
          toast('Failed: ' + err.message);
          renderToday();
        });
      };
      if (approving) return go();
      return openConfirm({
        title: 'Deny this phone?',
        body: 'They will not be able to receive routes on it. They can ask again.',
        confirmLabel: 'YES, DENY IT',
        danger: true
      }, go);
    }

    if (act === 'new-order') return openNewOrderSheet();
    if (act === 'review-match') {
      return api('/operator/reviews', { method: 'POST', body: {
        review_match_id: id, route_stop_id: t.getAttribute('data-stop') } })
        .then(function (r) {
          /* MATCHED IS NOT THE SAME AS PAID (P5C, 2026-09-20).
           *
           * A five-star review from before HSF's bonus ledger existed may already have been
           * paid by hand — the owner's sheet has a column for exactly that, and it is empty on
           * every row, so HSF knows nothing either way. The match is recorded; the money waits
           * for somebody to say it was not already handed over. */
          if (r.bonus_advisory) {
            loadReviews();
            return reviewBonusVerifySheet(id, t.getAttribute('data-stop'), r.bonus_decision);
          }
          toast(r.bonus_id ? 'Matched — $5 credited' : 'Matched');
          loadReviews();
        })
        .catch(function (err) { toast('Failed: ' + err.message); });
    }
    if (act === 'review-reject') {
      return api('/operator/reviews', { method: 'POST', body: {
        review_match_id: id, reject: true } })
        .then(function () { toast('Marked as not ours'); loadReviews(); })
        .catch(function (err) { toast('Failed: ' + err.message); });
    }
    if (act === 'order-edit') return openOrderSheet(id);
    if (act === 'order-move') return moveOrderToDate(id);
    /* ---- 5.0H.81D: the day workspace and its review ---- */
    if (act === 'open-review') {
      state.dayView = 'review'; state.editRoute = false; state.openStop = null; state.lastEdit = null;
      var seenM = dayModel();
      if (seenM.hasPlan) {
        wsSeen(state.routeDate, { deliveries: seenM.deliveries,
          finish: seenM.drivers[0] && seenM.drivers[0].finish, at: new Date().toISOString() });
      }
      render(); return;
    }
    if (act === 'close-review') { state.dayView = 'workspace'; state.editRoute = false; render(); return; }
    if (act === 'edit-route') { state.editRoute = !state.editRoute; state.openStop = null; paintReview(); return; }
    if (act === 'review-map') {
      state.showMap = !state.showMap;
      if (state.showMap) loadMap(); else if (el('mapCard')) el('mapCard').hidden = true;
      paintReviewTools(dayModel());
      return;
    }
    if (act === 'stop-open') { state.openStop = state.openStop === id ? null : id; paintReview(); return; }
    if (act === 'stop-first') return decide({ action: 'FIRST', order_id: id }, 'Making it first', id);
    if (act === 'stop-up') return moveStopBy(id, t.getAttribute('data-driver'), -1);
    if (act === 'stop-down') return moveStopBy(id, t.getAttribute('data-driver'), 1);
    if (act === 'stop-driver') return openAnotherDriverSheet(id, t.getAttribute('data-driver'));
    if (act === 'stop-assign') {
      closeSheet();
      return decide({ action: 'ASSIGN', order_id: id, driver_id: t.getAttribute('data-driver') },
        'Moving it to another driver', id);
    }
    if (act === 'edit-undo') {
      var undoBody = state.lastEdit && state.lastEdit.undo;
      if (!undoBody) return;
      return decide(undoBody, 'Undo', null);
    }
    /* ONE WRITE FOR THE WHOLE CARD (LC1.1).
     *
     * Was `avail-until`, which could only send an end and always sent it as hard. Both fields go
     * together now, each one optional, and an end is only a deadline when somebody said so.
     *
     * NOTHING IS INVENTED HERE. A blank field sends an empty string, which the endpoint stores as
     * NULL; it never substitutes an operating default, because a default is HSF's assumption and
     * writing it back would put words in a driver's mouth. */
    if (act === 'avail-hours') {
      var hd = t.getAttribute('data-driver');
      var fromEl = document.querySelector('[data-from-input="' + hd + '"]');
      var untilEl = document.querySelector('[data-until-input="' + hd + '"]');
      var hardEl = document.querySelector('[data-hard-input="' + hd + '"]');
      var from = ((fromEl && fromEl.value) || '').trim();
      var by = ((untilEl && untilEl.value) || '').trim();
      var isHard = true;   /* "Must leave by" is a limit by definition */
      /* His answer is whatever it already is; this is about hours, not about changing a yes into
         a maybe. The card only shows these fields for YES and MAYBE. */
      var box = document.querySelector('[data-hours-for="' + hd + '"]');
      var current = (box && box.getAttribute('data-answer')) || 'YES';
      var hoursBody = { date: state.routeDate, driver_id: hd, response: current,
        requested_start: from };
      /* A hard end IS the end; a soft one is an expectation. One field, one flag, and the
         endpoint refuses a hard end on anything but a YES. */
      if (by) hoursBody.must_be_done_by = by;
      else hoursBody.must_be_done_by = '';
      return api('/operator/availability', { method: 'POST', body: hoursBody })
        .then(function (r) {
          toast((r && r.says) || 'Recorded.');
          return loadBoard().then(function (board) {
            var sh = el('sheetBody');
            if (sh && board) sh.innerHTML = availabilityHtml(board);
            loadPlan();
          });
        }).catch(function (err) { toast(err.message); });
    }

    /* ---- 5.0H.49: the map, and where a reload happens ---- */
    if (act === 'map-stop') return paintMapDetail('stop', id);
    if (act === 'map-leg') return paintMapDetail('leg', id);
    if (act === 'map-driver') return focusDriver(id);
    if (act === 'md-load') return loadManualDay();
    if (act === 'md-save') return saveManualDay();
    if (act === 'map-fit') return fitDay();
    if (act === 'map-expand') return toggleMapExpanded();
    /* THE ONE DOOR OUT OF A COMMITTED DAY. It asks the server for a fresh plan
       — which is the only thing that can produce a different assignment — and
       shows it as a proposal. Approving it writes a new route version; walking
       away changes nothing. */
    /* ---- SAT-CREW: the owner's crew and OWNER OUT BY ---- */
    if (act === 'crew-toggle') { var cd = el('crewCtl'); state.crewOpen = !(cd && cd.open); return; }
    if (act === 'crew-mode') {
      var md = t.getAttribute('data-mode') === 'USE_ALL' ? 'USE_ALL' : 'DEFAULT';
      return crewPost(md === 'USE_ALL' ? { mode: 'USE_ALL', include: [] } : { mode: 'DEFAULT', include: [], exclude: [] });
    }
    if (act === 'crew-save') {
      var picks = Array.prototype.slice.call(document.querySelectorAll('[data-crew-driver]'));
      var ins = [], outs = [], auto = 0;
      picks.forEach(function (p) {
        var v = p.value, who = p.getAttribute('data-crew-driver');
        if (v === 'IN') ins.push(who); else if (v === 'OUT') outs.push(who); else auto += 1;
      });
      var outEl = document.querySelector('[data-crew-out]'), doneEl = document.querySelector('[data-crew-done]');
      /* Everyone left in, nobody left to HSF: that IS "use all committed". */
      var useAll = !auto && ins.length > 0;
      return crewPost({ mode: useAll ? 'USE_ALL' : 'DEFAULT', include: useAll ? [] : ins, exclude: outs,
        owner_out_by: ((outEl && outEl.value) || '').trim() || null,
        all_done_by: ((doneEl && doneEl.value) || '').trim() || null });
    }
    if (act === 'plan-repair') return openRepair();
    if (act === 'repair-approve') return approveRepair();
    if (act === 'reload-where') return openReloadSheet(id);

    /* ---- back to HSF's own plan: every decision for the day removed ---- */
    if (act === 'pin-reset') {
      var resetDate = state.routeDate;
      return mutate('/operator/route-pins', { date: resetDate, action: 'RESET' }, {
        intent: 'reset_' + resetDate, keyField: 'write_key', sameKeyRetry: true
      }).then(function (out) {
        state.lastEdit = (out.state === 'COMMITTED' || out.state === 'SAVED')
          ? { date: resetDate, already: true, says: 'Back to HSF\u2019s plan.' }
          : { date: resetDate, unknown: mutationWords(out, 'Going back to HSF\u2019s plan') };
        return loadPlan();
      });
    }
    if (act === 'ref-override') return openReferralOverrideSheet(t.getAttribute('data-id'));
    if (act === 'ref-clear') {
      return api('/operator/referral-override', { method: 'POST',
        body: { date: state.routeDate, order_id: t.getAttribute('data-id'), action: 'CLEAR' } })
        .then(function () { toast('Back to going with the referrer'); return loadPlan(); });
    }
    if (act === 'open-availability') return openAvailabilitySheet();
    if (act === 'avail-set') {
      return setDriverAvailability(t.getAttribute('data-driver'),
                                   t.getAttribute('data-response'));
    }
    if (act === 'truck-pick') {
      return setDayTruck(t.getAttribute('data-driver'), t.getAttribute('data-truck'));
    }
    if (act === 'ask-truck') return openAskTruckSheet(t.getAttribute('data-driver'));
    if (act === 'copy-ask-truck') {
      var box = el('askTruckText');
      if (!box) return;
      box.focus(); box.select();
      var done = false;
      try { done = document.execCommand('copy'); } catch (e) { done = false; }
      if (!done && navigator.clipboard) {
        return navigator.clipboard.writeText(box.value)
          .then(function () { toast('Copied — send it from your own Messages'); })
          .catch(function () { toast('Select the text and copy it yourself'); });
      }
      toast(done ? 'Copied — send it from your own Messages'
                 : 'Select the text and copy it yourself');
      return;
    }
    /* 5.0H.81E: 'quick-cap' (ABOUT N JUNIORS) is retired; nobody guesses what a
       truck holds. The truck sheet records the bed and shows what HSF plans with. */
    if (act === 'fix-truck') return openTruckSheet(id);
    if (act === 'rdy-returned') {
      return api('/operator/readiness', { method: 'POST', body: {
        driver_id: t.getAttribute('data-driver'),
        item_key: t.getAttribute('data-item'),
        date: t.getAttribute('data-date'),
        state: 'CONFIRMED', phase: 'RETURN',
        write_key: 'ret_' + t.getAttribute('data-driver') + '_' + t.getAttribute('data-item')
      } }).then(function () { loadDriverReadiness(state.routeDate); toast('Recorded'); })
        .catch(function (err) { toast(err.message); });
    }
    if (act === 'order-tab') { state.orderTab = id; renderOrders(); return; }
    if (act === 'rr-copy') {
      var rrBox = el('rrText_' + id);
      if (rrBox && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(rrBox.textContent).then(
          function () { toast('Copied. Send it from your phone, then tap I SENT IT'); },
          function () { toast('Select the text and copy it yourself'); });
      } else { toast('Select the text and copy it yourself'); }
      return;
    }
    if (act === 'rr-copy-approve') {
      /* Copy first, inside the tap (a phone only allows the clipboard during the tap), then approve. */
      var rrBox2 = el('rrText_' + id);
      var copied = rrBox2 && navigator.clipboard && navigator.clipboard.writeText
        ? navigator.clipboard.writeText(rrBox2.textContent).then(function () { return true; }, function () { return false; })
        : Promise.resolve(false);
      return copied.then(function (ok) {
        return reorderAction(id, { action: 'APPROVE' }, ok
          ? 'Copied. Send it from your phone, then tap I SENT IT'
          : 'Approved. Select the text and copy it yourself');
      });
    }
    if (act === 'rr-approve') return reorderAction(id, { action: 'APPROVE' }, 'Approved. Copy it and send it from your phone');
    if (act === 'rr-hold') return reorderAction(id, { action: 'HOLD' }, 'On hold');
    if (act === 'rr-release') return reorderAction(id, { action: 'RELEASE' }, 'Back in the queue');
    if (act === 'rr-sent') return reorderAction(id, { action: 'SENT' }, 'Marked sent');
    if (act === 'rr-follow-sent') return reorderAction(id, { action: 'FOLLOW_UP_SENT' }, 'Follow-up marked sent. No more texts this season');
    if (act === 'rr-skip') return reorderAction(id, { action: 'SKIP' }, 'Skipped for this season');
    if (act === 'rr-stop') return reorderAction(id, { action: 'STOP' }, 'They will not be texted again');
    if (act === 'rr-reply') return openReorderReplySheet(id);
    if (act === 'add-revenue') return openRevenueSheet();
    if (act === 'past-sale') return openPastSaleSheet();
    /* CORRECT RECORD (data-repair-1): a quiet control on the screens where the record is shown. */
    if (act === 'repair-sale') return openMoveSaleSheet(id);
    if (act === 'repair-driver') return openRepairPicker(t.getAttribute('data-driver'), t.getAttribute('data-date'), t.getAttribute('data-name'));
    if (act === 'repair-tip') return openTipSheet(id);
    if (act === 'repair-day') return openWrongDaySheet(id, t.getAttribute('data-date'));
    if (act === 'repair-settle') return openSettleSheet(id);
    if (act === 'add-expense') return openExpenseSheet();
    if (act === 'driver-hours') return openDriverHoursSheet(id);
    if (act === 'hours-allday' || act === 'hours-by' || act === 'hours-cannot') {
      /* `state.todayData`, NOT `state.today` (5.0H.79G). `state.today` is never
         set, so all three answers threw here and nothing was ever saved. */
      var day = (state.todayData && state.todayData.saturday && state.todayData.saturday.date) ||
                state.routeDate;
      var body = { date: day, driver_id: id };
      if (act === 'hours-cannot') { body.response = 'NO'; }
      else if (act === 'hours-allday') {
        body.response = 'YES'; body.must_be_done_by = '';
        /* "THE WHOLE DAY" MEANS THIS ROUTE'S DAY (5.0H.79G): recorded as his
           expected end at the finish the question asked about, never as a hard
           limit. Recorded as nothing, the question could not be answered. */
        var until = t.getAttribute('data-until');
        if (until) body.estimated_end = until;
      }
      else {
        var by = ((el('hoursBy') || {}).value || '').trim();
        if (!by) { toast('Pick a time first.'); return; }
        body.response = 'YES'; body.must_be_done_by = by;
      }
      return api('/operator/availability', { method: 'POST', body: body })
        .then(function (r) {
          toast((r && r.says) || 'Recorded.');
          closeSheet(); render();
        }).catch(function (e) { toast((e && e.message) || 'That did not save.'); });
    }
    if (act === 'go-availability') {
      /* Same `state.today` crash as the hours sheet (5.0H.79G); and the date goes
         through the one writer, as `stage-go` does. */
      var gad = state.todayData && state.todayData.saturday && state.todayData.saturday.date;
      if (gad) adoptRouteDate(gad);
      return go('routes');
    }
    if (act === 'go-contingency') { return openContingencySheet(); }

    if (act === 'packet-load') {
      var pd = (val('packetDate') || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(pd)) { toast('Pick a day first'); return; }
      var box = el('packetBody');
      if (box) box.innerHTML = '<p class="sub">Building…</p>';
      return api('/operator/fallback-packet?date=' + encodeURIComponent(pd))
        .then(function (r) {
          var b = el('packetBody'); if (b) b.innerHTML = packetHtml(r);
          /* ONE PRIMARY AT A TIME: once the page is built, PRINT THIS is the thing to do. */
          var bb = el('packetBuild');
          if (bb && b && b.querySelector('[data-act="packet-print"]')) bb.className = 'btn btn--quiet btn--sm';
        }).catch(function (err) {
          var b = el('packetBody');
          if (b) b.innerHTML = '<p class="note-inline">Could not build it: ' +
            esc(err && err.message ? err.message : 'unknown') + '</p>';
        });
    }
    if (act === 'packet-print') { try { window.print(); } catch (e) {} return; }
    if (act === 'truth-review') { return openMoneyTruthSheet(); }
    if (act === 'go-labor-end') {
      /* From TODAY's RETURN TIME REQUIRED card: MONEY, then Needs attention open on the fresh answer. */
      if (state.screen !== 'money') state.moneyDate = state.screen === 'today' ? closingDayFromToday() : null;
      state.screen = 'money'; render();
      return api('/operator/money-truth').then(function (d) {
        state.moneyTruth = d || null;
        if (el('truthBody')) paintMoneyTruth();
        openMoneyTruthSheet();
      }).catch(function () { toast('Needs attention did not load. Open it from MONEY.'); });
    }
    if (act === 'truth-verify') {
      var tvRow = document.querySelector('[data-truth-pay="' + id + '"]');
      if (!tvRow) return;
      var tvSays = tvRow.querySelector('.tv-says');
      var tvRaw = String((tvRow.querySelector('.tv-paid') || {}).value || '').replace(/[$,\s]/g, '');
      if (!/^\d+(\.\d{1,2})?$/.test(tvRaw)) {
        if (tvSays) tvSays.textContent = 'Type the amount that actually arrived, like 295 or 200.50.';
        return;
      }
      if (tvSays) tvSays.textContent = 'Saving…';
      return api('/operator/money-truth', { method: 'POST', body: {
        action: 'VERIFY_PAYMENT', order_id: id, paid_cents: Math.round(parseFloat(tvRaw) * 100),
        method: (tvRow.querySelector('.tv-method') || {}).value,
        source: (tvRow.querySelector('.tv-source') || {}).value,
        reason: 'Verified on MONEY → Needs attention' } })
        .then(function (r) {
          if (tvSays) tvSays.textContent = r.changed === false ? 'Already recorded. Nothing changed.'
            : 'Saved. ' + truthDollars(r.received_cents) + ' received' +
              (r.outstanding_cents ? ', ' + truthDollars(r.outstanding_cents) + ' still owed.' : '.');
          loadMoneyTruth();
        })
        .catch(function (e) { if (tvSays) tvSays.textContent = e.message; });
    }
    if (act === 'truth-cash') {
      var tcRow = document.querySelector('[data-truth-cash="' + id + '"]');
      if (!tcRow) return;
      var tcSays = tcRow.querySelector('.tv-says');
      var tcWhere = (tcRow.querySelector('.tc-where') || {}).value || 'HOUSE';
      var tcDate = String((tcRow.querySelector('.tc-date') || {}).value || '').trim();
      if (tcWhere === 'BANKED' && !/^\d{4}-\d{2}-\d{2}$/.test(tcDate)) {
        if (tcSays) tcSays.textContent = 'Pick the day it was banked.';
        return;
      }
      if (tcSays) tcSays.textContent = 'Saving…';
      return api('/operator/money-truth', { method: 'POST', body: {
        action: 'CASH_NOT_BANKED', route_stop_id: id, where: tcWhere,
        deposited_on: tcWhere === 'BANKED' ? tcDate : null } })
        .then(function (r) {
          if (tcSays) tcSays.textContent = r.already ? 'Already recorded. Nothing changed.' : (r.says || 'Saved.');
          loadMoneyTruth();
        })
        .catch(function (e) { if (tcSays) tcSays.textContent = e.message; });
    }
    if (act === 'truth-labor') {
      var tlRow = document.querySelector('[data-truth-labor="' + id + '"]');
      if (!tlRow) return;
      var tlSaysL = tlRow.querySelector('.tv-says');
      var tlAnswer = (tlRow.querySelector('.tl-answer') || {}).value || '';
      var tlTime = String((tlRow.querySelector('.tl-time') || {}).value || '').trim();
      if (!tlAnswer) { if (tlSaysL) tlSaysL.textContent = 'Say how the day ended.'; return; }
      if (tlAnswer === 'RETURNED' && !/^\d{1,2}:\d{2}$/.test(tlTime)) {
        if (tlSaysL) tlSaysL.textContent = 'Say what time he got back to the barn.';
        return;
      }
      if (tlSaysL) tlSaysL.textContent = 'Saving…';
      return api('/operator/money-truth', { method: 'POST', body: {
        action: 'LABOR_END', route_id: id, answer: tlAnswer, return_time: tlAnswer === 'RETURNED' ? tlTime : null } })
        .then(function (r) {
          if (tlSaysL) tlSaysL.textContent = r.already ? 'Already recorded. Nothing changed.' : (r.says || 'Saved.');
          loadMoneyTruth();
        })
        .catch(function (e) { if (tlSaysL) tlSaysL.textContent = e.message; });
    }
    if (act === 'truth-link') {
      var tlBtn = document.querySelector('[data-act="truth-link"][data-id="' + id + '"]');
      var tlSays = tlBtn && tlBtn.parentNode.querySelector('.tv-says');
      if (tlSays) tlSays.textContent = 'Saving…';
      return api('/operator/money-truth', { method: 'POST', body: {
        action: 'LINK_ENTRY', entry_id: id,
        order_ids: String((tlBtn && tlBtn.getAttribute('data-orders')) || '').split(',').filter(Boolean),
        reason: 'Confirmed on MONEY → Needs attention' } })
        .then(function () { if (tlSays) tlSays.textContent = 'Linked. That money is counted once.'; loadMoneyTruth(); })
        .catch(function (e) { if (tlSays) tlSays.textContent = e.message; });
    }
    if (act === 'recovery-open') {
      /* FROM TODAY NOTHING HAS LOADED THE LIST THIS SHEET READS (operator-dead-ends-1). The sheet looks
         the make-good up in what ORDERS loaded; opened from a TODAY card on a phone that had not visited
         ORDERS, it found nothing and returned without a word — a card whose button did nothing. */
      var recKnown = (state.recoveries || []).some(function (x) { return x.service_recovery_id === id; }) ||
        (state.orders || []).some(function (x) { return x.service_recovery_id === id; });
      if (recKnown) return openRecoverySheet(id);
      return api('/operator/orders').then(function (data) {
        state.orders = data.orders || [];
        state.recoveries = data.service_recovery || [];
        openRecoverySheet(id);
      }).catch(function (err) { toast('Could not open that: ' + err.message); });
    }
    if (act === 'recovery-resolve') {
      return api('/operator/back-office', { method: 'POST', body: { recovery_action: {
        id: id, action: 'RESOLVE',
        resolution: (el('recResolution') || {}).value || 'RESOLVED_WITH_CUSTOMER',
        note: ((el('recResolveNote') || {}).value || '').trim() || null } } })
        .then(function (r) { toast((r && r.says) || 'Settled.'); closeSheet();
          if (state.screen === 'today') renderToday(); else render(); })
        .catch(function () { toast('That did not save.'); });
    }
    if (act === 'recovery-move') {
      var to = ((el('recMove') || {}).value || '').trim();
      if (!to) { toast('Pick a day first.'); return; }
      return api('/operator/back-office', { method: 'POST', body: {
        recovery_action: { id: id, action: 'MOVE', date: to } } })
        .then(function (r) { toast((r && r.says) || 'Moved.'); closeSheet(); loadOrders(); })
        .catch(function (e) { toast((e && e.message) || 'That did not save.'); });
    }
    if (act === 'recovery-unschedule') {
      return api('/operator/back-office', { method: 'POST', body: {
        recovery_action: { id: id, action: 'UNSCHEDULE' } } })
        .then(function (r) { toast((r && r.says) || 'Taken off the day.'); closeSheet(); loadOrders(); })
        .catch(function (e) { toast((e && e.message) || 'That did not save.'); });
    }
    if (act === 'recovery-cancel') {
      var why = ((el('recCancelReason') || {}).value || '').trim();
      if (!why) { toast('Say why, so the record explains itself later.'); return; }
      return api('/operator/back-office', { method: 'POST', body: {
        recovery_action: { id: id, action: 'CANCEL', reason: why } } })
        .then(function (r) { toast((r && r.says) || 'Cancelled.'); closeSheet(); loadOrders(); })
        .catch(function (e) { toast((e && e.message) || 'That did not save.'); });
    }
    if (act === 'recovery-price-change') {
      /* The amount box exists only when an amount is what you chose. */
      var sel = el('recPrice'), row = el('recAmountRow');
      if (sel && row) row.hidden = sel.value !== 'CUSTOM_PRICE';
      return;
    }
    if (act === 'recovery-schedule') {
      /* ONE COMMAND: the day and the price together, so the delivery cannot be created at a
         price nobody chose. The server refuses the whole thing if the amount cannot be read. */
      var how = (el('recPrice') || {}).value || 'COMPLIMENTARY';
      var amt = ((el('recAmount') || {}).value || '').trim();
      if (how === 'CUSTOM_PRICE' && !amt) { toast('How much should the customer pay?'); return; }
      var payload = { service_recovery_id: id, pricing_treatment: how,
        requested_date: ((el('recDate') || {}).value || '').trim() || undefined };
      if (how === 'CUSTOM_PRICE') payload.charge = amt;
      return api('/operator/orders', { method: 'POST', body: payload })
        .then(function () {
          toast('Scheduled. It is on the day as a delivery now.');
          closeSheet(); loadOrders();
        }).catch(function (e) { toast((e && e.message) || 'That did not save.'); });
    }
    if (act === 'pay-person') return openPaySheet(id);
    if (act === 'day-packet') return openDayPacket(t.getAttribute('data-date') || state.routeDate);
    if (act === 'dp-copy') return copyDayPacket(t.getAttribute('data-kind'), t);
    if (act === 'dp-sent') return sendDayPacket(t.getAttribute('data-kind'), t);
    if (act === 'dp-equip') return toggleDpEquipment(t.getAttribute('data-driver'), t.getAttribute('data-item'), t);
    if (act === 'dp-weather') return saveDpWeather();

    /* THE DAY'S MONEY (MB1). Depositing is one tap on what is actually in the house; a second
       tap moves nothing, and says so rather than pretending it worked. */
    if (act === 'dm-deposit') {
      var dmDate = (state.dayMoney && state.dayMoney.date) || moneyDate();
      return api('/operator/day-money', { method: 'POST', body: { date: dmDate, action: 'deposit' } })
        .then(function (r) {
          var d = r || {};
          toast(d.already ? 'That cash was already deposited.'
            : 'Deposited ' + dmMoney(d.amount_cents) + '.');
          if (d.day) { state.dayMoney = d.day; paintDayMoney(); }
          loadBackOffice();
        }).catch(function () { toast('That did not save.'); });
    }
    if (act === 'dm-hours') return openHoursSheet(t.getAttribute('data-driver'), t.getAttribute('data-date'));
    if (act === 'dm-hours-save') {
      var hrs = ((el('dmHours') || {}).value || '').trim();
      if (!hrs || !(Number(hrs) > 0)) { toast('How many hours?'); return; }
      /* ONE DAY, ONE RECORD (money-books-fixes-1, B2). When the day already has hours, the server
         refuses a second entry; it is saved only as ADDITIONAL work, with the reason typed here. */
      var extraWhy = ((el('dmHoursWhy') || {}).value || '').trim();
      /* ONE KEY PER OPENING OF THE SHEET (ops-integrity-1, BUG-1): a second tap, or a retry after a
         lost reply, is the same hours, and the server answers it with the record it already has. */
      var workBody = { driver_id: t.getAttribute('data-driver'), work_date: t.getAttribute('data-date'), hours: hrs,
        write_key: t.getAttribute('data-key') || null };
      if (el('dmHoursWhy')) {
        if (!extraWhy) { toast('Say why these hours are extra.'); return; }
        workBody.additional = true; workBody.additional_reason = extraWhy;
      }
      return api('/operator/back-office', { method: 'POST', body: { work: workBody } }).then(function (r) {
        /* Recording the hours is only half the job: what HSF owes is worked out from them in
           the same breath, so the answer is on the screen before Bray looks away. */
        var wid = r && r.work_id;
        if (r && r.already) {
          t.setAttribute('data-already', '1');
          /* A DIFFERENT FIGURE IS NEVER SILENTLY DROPPED (operator-silent-failures-1, B5).
             The sheet's key is spent by the first attempt, so a second attempt with a corrected figure
             is answered with the FIRST record and this used to close with "Already recorded." while pay
             was worked out from the old hours. Compare, and say both numbers. */
          var typedMin = Math.round(Number(hrs) * 60);
          if (isFinite(typedMin) && r.minutes !== undefined && r.minutes !== null && typedMin !== Number(r.minutes)) {
            t.setAttribute('data-mismatch', JSON.stringify({ recorded: r.hours_display, typed: hrs }));
          }
        }
        return wid ? api('/operator/back-office', { method: 'POST', body: { calculate: wid } })
          : null;
      }).then(function () {
        var mm = t.getAttribute('data-mismatch');
        if (mm) {
          var diff = JSON.parse(mm);
          var xbox = el('dmHoursExtra');
          if (xbox) {
            xbox.innerHTML = '<p class="note-inline" data-hours-mismatch="1">Already recorded as ' + esc(diff.recorded) +
              ' h. You typed ' + esc(diff.typed) + ' h. Nothing was changed, and pay is still worked out from ' +
              esc(diff.recorded) + ' h. If the ' + esc(diff.typed) + ' h is extra work on top of that, tap the button ' +
              'below and say why. Otherwise close this and leave the record as it is.</p>' +
              '<label class="fld"><span>Why are these hours extra?</span>' +
                '<input id="dmHoursWhy" type="text" autocomplete="off" placeholder="for example: drive back to the barn"></label>';
          }
          /* The first key is spent. A fresh one means the next tap meets the one-day-one-record rule
             (and its "additional hours, with a reason" way through), not a replay of the old record. */
          t.setAttribute('data-key', 'hrs-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
          t.removeAttribute('data-mismatch'); t.removeAttribute('data-already');
          t.textContent = 'RECORD AS ADDITIONAL HOURS';
          toast('Already recorded as ' + diff.recorded + ' h. Nothing was changed.');
          loadDayMoney(t.getAttribute('data-date'));
          loadBackOffice();
          return;
        }
        toast(t.getAttribute('data-already') ? 'Already recorded.' : 'Hours recorded.');
        closeSheet();
        loadDayMoney(t.getAttribute('data-date'));
        loadBackOffice();
      }).catch(function (e) {
        var code = e && e.payload && e.payload.error && e.payload.error.code;
        if (code === 'WORK_ALREADY_RECORDED') {
          var box = el('dmHoursExtra');
          if (box && !el('dmHoursWhy')) {
            box.innerHTML = '<p class="note-inline">' + esc(e.message) + '</p>' +
              '<label class="fld"><span>Why are these hours extra?</span>' +
                '<input id="dmHoursWhy" type="text" autocomplete="off" placeholder="for example: drive back to the barn"></label>';
            t.textContent = 'RECORD AS ADDITIONAL HOURS';
          } else { toast(e.message); }
          return;
        }
        toast((e && e.message) || 'That did not save.');
      });
    }
    if (act === 'cash-received') return confirmCashReceived(id);
    if (act === 'rec-accept') return decideRecommendation(t, true);
    if (act === 'rec-keep') return decideRecommendation(t, false);
    if (act === 'past-delivery') return openPastDeliverySheet(id);
    if (act === 'cancel-order') return cancelOrder(id);
    if (act === 'go-paid') { state.screen = 'paid'; render(); window.scrollTo(0, 0); return; }
    if (act === 'paid-confirm') {
      return api('/operator/money', { method: 'POST', body: { route_stop_id: t.getAttribute('data-stop'), action: 'ELECTRONIC_VERIFIED',
        amount_cents: Number(t.getAttribute('data-cents')) } })
        .then(function (r) { moneyRecorded(r); renderPaid(); })
        .catch(function (err) { toast('That did not save: ' + err.message); });
    }
    if (act === 'paid-other') {
      var pStop = t.getAttribute('data-stop'), pDue = t.getAttribute('data-due') || '';
      return openSheet({
        title: 'How much actually arrived?', subtitle: 'What you can see in the account, not what was expected', okLabel: 'RECORD IT', focus: '#verifyAmt',
        body: fieldHtml('verifyAmt', 'Amount received ($)', pDue ? (Number(pDue) / 100).toFixed(2) : '', { inputmode: 'decimal' }) + dontKnowHtml(),
        onSave: function () {
          var cents = Math.round(Number(String(val('verifyAmt')).replace(/[^0-9.]/g, '')) * 100);
          if (!isFinite(cents)) return Promise.reject(new Error('Enter an amount.'));
          return api('/operator/money', { method: 'POST', body: { route_stop_id: pStop, action: 'ELECTRONIC_VERIFIED', amount_cents: cents } })
            .then(function (r) { moneyRecorded(r); renderPaid(); });
        }
      });
    }
    if (act === 'delete-order') return deleteOrder(id);
    if (act === 'dont-know') { closeSheet(); toast('Left blank. It stays unknown.'); return; }
    if (act === 'discard-draft') {
      return openConfirm({ title: 'Throw this draft away?', body: 'What you typed is cleared.',
        detail: 'Nothing was created, so nothing else changes.', danger: true, confirmLabel: 'DISCARD THE DRAFT' }, function () {
        saveDraft(null); closeSheet(); toast('Draft thrown away');
      });
    }
    if (act === 'revenue-classify') return openClassifySheet(id);
    if (act === 'legacy-import') return openLegacyImportSheet();
    if (act === 'texts-checked') return markTextsChecked();
    if (act === 'go-avail') { state.screen = 'more:avail'; render(); return; }
    /* OPEN SATURDAY TO FIX (Q3 S4): straight to the day's review, where the send bar has the fix. */
    if (act === 'go-review') {
      var gvd = t.getAttribute('data-date');
      if (gvd) adoptRouteDate(gvd);
      state.screen = 'routes'; state.dayView = 'review'; state.editRoute = false; state.openStop = null;
      render(); return;
    }
    if (act === 'go-routes') {
      /* THE DAY THE BUTTON IS ABOUT (5.0H.79G). PLAN TOMORROW and the Saturday
         card opened ROUTES on whichever day it last showed. A button that knows
         its day says so; one that does not keeps the old behaviour. */
      var grd = t.getAttribute('data-date');
      if (grd) adoptRouteDate(grd);
      if (overlayOpen()) closeSheet();
      state.screen = 'routes'; render(); return;
    }
    /* SEND THE TEXTS (5.0H.79G) — the Saturday card's way into the same send
       queue a message card starts, holding only that day's texts, so "1 of 4"
       means the four customers that day. */
    if (act === 'texts-open') {
      var tdate = t.getAttribute('data-date');
      return api('/operator/messages-due').then(function (d) {
        var todo = (d.due || []).filter(function (x) {
          return x.due_status !== 'SENT' && /^DAY_BEFORE/.test(String(x.kind || '')) &&
            (!tdate || x.delivery_date === tdate);
        });
        if (!todo.length) { toast('No customer texts are due for that day'); return renderToday(); }
        state.msgQueue = todo.slice(1);
        state.msgQueueTotal = todo.length;
        openMessageSheet(todo[0]);
      }).catch(function (err) { toast('Failed: ' + err.message); });
    }
    if (act === 'go-money') {
      if (state.screen !== 'money') state.moneyDate = state.screen === 'today' ? closingDayFromToday() : null;
      /* A card or a review line can name the day and the place on MONEY it is about
         (operator-dead-ends-1): data-date is the day, data-focus is 'pay' (People to pay) or 'cash'
         (Cash not yet with HSF). */
      var gmDate = isoOf(t.getAttribute('data-date'));
      if (gmDate) state.moneyDate = gmDate;
      state.moneyFocus = t.getAttribute('data-focus') || null;
      if (overlayOpen()) closeSheet();
      state.screen = 'money'; render(); return;
    }
    if (act === 'today-more') { setTodayPage('more'); return; }
    if (act === 'go-today') { state.screen = 'today'; state.todayPage = 'lead'; render(); return; }
    if (act === 'msg-handled') return openAlreadyHandledSheet(id, t.getAttribute('data-mtype'));

    /* ONE BUTTON, WHATEVER STAGE THE DAY IS IN.

       Underneath, planning a Saturday is several operations against several
       endpoints. Harlan does not have a word for any of them and should not need
       one. The stage decides where this goes and what runs on arrival; the card
       above it already said, in English, what is about to happen. */
    if (act === 'stage-go') {
      var stage = t.getAttribute('data-stage');
      /* THE TAP THAT CAUSED THE CONTRADICTION (5.0H.56 continuation, Item 1).

         This assigned `state.routeDate` and then navigated. The heading was
         rendered from the new day, the field from the new day — and any request
         already in flight for the PREVIOUS day landed afterwards and painted
         its answer underneath. Setting the date before `render()` is still
         right; doing it through the one writer is what makes the rest of the
         screen follow. */
      var sat = state.todayData && state.todayData.saturday;
      if (sat && sat.date) adoptRouteDate(sat.date);
      if (stage === 'CLOSE_MONEY') { state.screen = 'money'; render(); return; }
      state.screen = 'routes';
      state.dayView = 'workspace';
      state.stageIntent = stage;
      render();
      return;
    }
    if (act === 'more-open') {
      var moreDate = t.getAttribute('data-date');
      if (moreDate && /^\d{4}-\d{2}-\d{2}$/.test(moreDate)) state.packetDate = moreDate;
      /* HISTORICAL_CLOSEOUT_NEEDED names the day and the orders (operator-dead-ends-1): RECORD A MANUAL DAY
         opens on that day, already showing it, with those customers marked. */
      if (id === 'manualday') {
        state.manualDayAsk = isoOf(moreDate)
          ? { date: isoOf(moreDate), orders: String(t.getAttribute('data-orders') || '').split(',').filter(Boolean) } : null;
      }
      state.screen = 'more:' + id; render(); return;
    }
    if (act === 'more-back') { state.screen = 'more'; render(); return; }
    if (act === 'back-routes') { state.screen = 'routes'; render(); return; }
    if (act === 'confirm-driver') {
      return openSheet({
        title: 'Confirm this driver is working',
        subtitle: 'They have not answered in the app. How do you know?',
        okLabel: 'RECORD MY CONFIRMATION',
        focus: '#dwcReason',
        body: '<p class="note-inline">This records YOUR word that they are working — ' +
          'it is not their answer. If you can still get them to reply, do that instead: ' +
          'the record is better when it is theirs.</p>' +
          fieldHtml('dwcReason', 'How you know', '', { placeholder: 'spoke to him at practice' }),
        onSave: function () {
          var reason = val('dwcReason');
          if (!reason || reason.trim().length < 4) {
            return Promise.reject(new Error('Say how you know — a confirmation with no ' +
              'reason is not evidence.'));
          }
          return api('/operator/confirm-driver', {
            method: 'POST',
            body: { driver_id: id, date: state.routeDate, reason: reason.trim() }
          }).then(function (r) {
            toast('Recorded — ' + r.driver_name + ' confirmed by you.');
            loadPlan();
          });
        }
      });
    }
    if (act === 'learn-start') {
      return api('/operator/practice', { method: 'POST', body: { action: 'START' } })
        .then(function () { toast('Practice started — nothing here is real'); loadLearn(); })
        .catch(function (err) { toast('Failed: ' + err.message); });
    }
    if (act === 'learn-reset') {
      return openConfirm({
        title: 'Remove your sandbox?',
        body: 'Every order, driver and truck this tutorial made for you is deleted.',
        detail: 'Nothing real is touched, and another Operator\u2019s sandbox is not either — ' +
          'only rows this session owns are removed.',
        confirmLabel: 'YES, RESET'
      }, function () {
        return api('/operator/practice', { method: 'POST', body: { action: 'RESET' } })
          .then(function (r) {
            toast('Practice data removed');
            loadLearn();
            return r;
          });
      });
    }
    if (act === 'sync-source') return openSyncSheet(id);
    if (act === 'thank-open') return openThankSheet(id);
    if (act === 'thank-handled') return recordThanks(id, 'ALREADY_HANDLED');
    if (act === 'pref-on' || act === 'pref-off') {
      return api('/operator/roster', {
        method: 'POST',
        body: { driver_id: id, preferred_group: act === 'pref-on' }
      }).then(function () {
        toast(act === 'pref-on' ? 'Added to preferred' : 'Removed from preferred');
        loadPreferred();
      }).catch(function (err) { toast('Failed: ' + err.message); });
    }

    if (act === 'msg-open') {
      var mtype = t.getAttribute('data-mtype');
      return api('/operator/messages-due').then(function (d) {
        var todo = (d.due || []).filter(function (x) { return x.due_status !== 'SENT'; });
        var row = todo.filter(function (x) {
          return x.order_id === id && x.type === mtype;
        })[0];
        if (!row) { toast('That message is no longer due'); return renderToday(); }
        /* THE CARD HE TAPPED STARTS THE RUN (5.0H.78). Opening one message on a
           Friday with four due used to end at TODAY, and he had to come back
           and find the next card himself. This request already knows what the
           others are; the rest of the stack costs nothing extra to queue, and
           needs no button of its own. */
        state.msgQueue = todo.filter(function (x) { return x !== row; });
        state.msgQueueTotal = todo.length;
        openMessageSheet(row);
      }).catch(function (err) { toast('Failed: ' + err.message); });
    }

    if (act === 'lock-now') {
      state.token = '';
      location.reload();          // back to the PIN gate; the device stays enrolled
      return;
    }

    if (act === 'sign-out-phone') {
      return openConfirm({
        title: 'Sign out of this phone?',
        body: 'This phone goes back to \u201cWho\u2019s using this phone?\u201d. Tap your name there and you are straight back in.',
        confirmLabel: 'YES, SIGN OUT'
      }, function () {
        var mine = loadDevice();
        /* Revoke this phone's own record first. If that fails the local token is still the only copy,
           so say so and stay signed in. A phone signed in before it knew its id just forgets itself. */
        var revoke = mine && mine.deviceId
          ? api('/operator/enroll?id=' + encodeURIComponent(mine.deviceId), { method: 'DELETE' })
          : Promise.resolve();
        return revoke.then(function () {
          forgetDevice();
          try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
          state.token = '';
          location.reload();
        }).catch(function (err) {
          toast('Could not sign out: ' + err.message + ' \u2014 this phone is still signed in');
        });
      });
    }

    if (act === 'remove-device') {
      return openConfirm({
        title: 'Remove this device?',
        body: 'This phone will be signed out for good. To register again it asks for access and another connected Operator phone approves it.',
        detail: 'Use LOCK NOW instead if you only want the PIN screen.',
        confirmLabel: 'YES, REMOVE IT',
        danger: true
      }, function () {
        /* Revoke server-side FIRST — if that fails the local token is still the
           only copy and we must not pretend it is gone. */
        return api('/operator/enroll').then(function (d) {
          var mine = (d.devices || []).filter(function (x) { return x.active; });
          var target = mine.length === 1 ? mine[0].id : null;
          var revoke = target
            /* api() rejects a refused revoke (port of 4ae1177, OS1), which lands in the catch
               below and keeps this phone signed in, as the comment above has always promised. */
            ? api('/operator/enroll?id=' + encodeURIComponent(target), { method: 'DELETE' })
            : Promise.resolve();
          return revoke.then(function () {
            forgetDevice();
            try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
            location.reload();
          });
        }).catch(function (err) {
          toast('Could not remove: ' + err.message + ' — this phone is still signed in');
        });
      });
    }

    /* EDIT NAME (operator-release-b-3). One field; the server refuses a blank or a name another active driver has, keeps
       the id (so his phone, routes and pay stay his) and writes the name before and after to the audit log. */
    if (act === 'rename-driver') {
      var rn = (state.roster || []).filter(function (r) { return r.id === id; })[0];
      if (!rn) { toast('That driver is not on the roster any more'); return loadRoster(); }
      return openSheet({
        title: 'Edit name', subtitle: 'Same person, same phone, same history. Only the name changes.',
        body: fieldHtml('rename_name', 'Name', rn.display_name, { req: true }) +
          '<p class="sub">This is how he shows on the roster, the routes and the texts. His paired phone is not affected.</p>',
        okLabel: 'SAVE NAME', focus: '#rename_name',
        onSave: function () {
          var typed = val('rename_name');
          if (!typed) return Promise.reject(new Error('Type a name first.'));
          return api('/operator/roster', { method: 'POST', body: { driver_id: id, display_name: typed } }).then(function (res) {
            toast(res && res.unchanged ? 'That is already his name.' : 'Saved: ' + res.display_name);
            loadRoster();
          });
        }
      });
    }

    if (act === 'mark-trained' || act === 'mark-needs-training') {
      var toStatus = act === 'mark-trained' ? 'READY' : 'NEEDS_TRAINING';
      var who = (state.roster || []).filter(function (r) { return r.id === id; })[0];
      var name = (who && who.display_name) || 'this driver';
      return openConfirm({
        title: toStatus === 'READY' ? 'Mark ' + name + ' TRAINED?' : 'Mark ' + name + ' NEEDS TRAINING?',
        body: toStatus === 'READY'
          ? name + ' will be offered for normal solo routes from now on.'
          : name + ' will stop being offered for solo routes. Any route already assigned to them is left alone and shown to you for review.',
        detail: 'This is recorded against your name.',
        confirmLabel: toStatus === 'READY' ? 'YES, MARK TRAINED' : 'YES, NEEDS TRAINING',
        danger: toStatus !== 'READY'
      }, function () {
        return api('/operator/roster', {
          method: 'POST',
          body: { driver_id: id, training_status: toStatus, note: 'Operator decision' }
        }).then(function (res) {
          toast(toStatus === 'READY' ? name + ' is marked TRAINED' : name + ' is marked NEEDS TRAINING');
          var routes = (res && res.routes_needing_review) || [];
          if (routes.length) {
            openInfo('Routes to review', '<p>' + routes.length + ' assigned route(s) involve ' + esc(name) + ':</p><ul>' +
              routes.map(function (r) {
                return '<li>' + esc(r.route_date) + (r.in_progress ? ' — <b>already under way, left running</b>' : '') +
                  '<br><span class="sub">' + esc(r.reason) + '</span></li>';
              }).join('') + '</ul>');
          }
          loadRoster();
        }).catch(function (err) { toast('Failed: ' + err.message); });
      });
    }
  });

  /* THE SECOND ACKNOWLEDGMENT UI IS GONE.

     ORDERS had its own: a box headed "Acknowledgment text", one unlabelled
     draft, no variant choice, no SUGGESTED DRAFT warning, no COPY TEXT, a
     button reading I SENT IT — RECORD IT, no idempotency key, and a toast for
     both success and failure. TODAY had the newer one. Same business decision,
     two implementations, and which screen the owner happened to be on decided
     what he saw and whether a duplicate was possible.

     Both screens now open the SAME component, built from the SAME server card.
     There is one acknowledgment experience because there is one function that
     draws it. */
  function openAck(orderId) {
    api('/operator/orders/' + orderId + '/acknowledge', { method: 'POST', body: { preview: true } })
      .then(function (res) {
        var card = res.card || {};
        if (card.sent) {
          openInfo('Already acknowledged',
            (card.sent_display || 'This order was already acknowledged.') +
            '\n\nReceiving an order happens once, so there is nothing more to send.');
          return;
        }
        if (!card.phone_ok) {
          openInfo('No phone number for this customer',
            'There is nowhere to send an acknowledgment, so HSF is not offering to record ' +
            'one.\n\nAdd a phone number to the order, or use ALREADY HANDLED on TODAY if ' +
            'you reached them another way.');
          return;
        }
        /* MR. + LAST NAME OR NO DRAFT (FIELD RELIABILITY SPRINT 1). */
        if (card.last_name_needed) {
          openInfo('Customer last name needed', lastNameNeededWords());
          return;
        }
        /* The one canonical sheet, in ACKNOWLEDGMENT shape. */
        openMessageSheet({
          kind: 'ACKNOWLEDGMENT',
          type: 'ACK_SENT',
          order_id: orderId,
          customer_name: card.customer_name,
          phone: card.phone,
          phone_ok: card.phone_ok,
          package: card.package,
          service: card.service,
          delivery_date: card.requested_date,
          due_status: 'DUE NOW',
          variants: card.variants || [],
          ack_fee: card.ack_fee || null,
          suggested_text: (card.variants && card.variants[0] && card.variants[0].text) || ''
        });
      })
      .catch(function (err) { toast('Could not build the text: ' + err.message); });
  }

  function sendDayBefore(orderId, btn) {
    var box = document.getElementById('db_' + orderId);
    var text = box ? box.value : '';
    api('/operator/comms', {
      method: 'POST',
      body: { order_id: orderId, type: 'DAY_BEFORE_SENT', body_text: text, confirm_sent: true, channel: 'SMS' }
    }).then(function () {
      toast('Day-before update recorded');
      btn.closest('.ordercard').remove();
    }).catch(function (err) { toast('Failed: ' + err.message); });
  }

  /* ---------- MONEY ---------- */

  /* ---------- MONEY ----------

     The old screen opened with a date picker and a "show all dates" button,
     which is a filter control, not an answer. The first thing this screen owes
     Harlan is the year: what HSF has captured, what actually arrived, what is
     still owed. Dates are a filter, and filters live further down. */

  /* Georgia's date, not the browser's UTC date. Between 8pm and midnight
     Eastern those are different days, and this one feeds MONEY. */
  function todayIso() { return HSFBusinessDate.today(); }
  /* The Georgia day of a stored value (ops-integrity-1): a bare YYYY-MM-DD as it is; an instant with
     its zone written on it by Georgia's calendar, never its UTC date (after 8 PM EDT, tomorrow). */
  function bizDayOf(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s) && isFinite(Date.parse(s))) {
      return HSFBusinessDate.today(s);
    }
    return s.slice(0, 10);
  }

  /* ---------------------------------------------------------------------------
     MONEY — the top of this screen answers the whole question.

     "Is the money in?" is one of the few jobs the owner actually named. It
     deserves a yes or a number, in that order, before anything else. Everything
     below the headline is there because something needs reconciling; on a clean
     week it is short.
     --------------------------------------------------------------------------- */
  /* HOW LONG CAN HE ACTUALLY WORK? (5.0H.78)
   *
   * Three answers, because there are three answers. He said yes to Saturday,
   * which is not the same as yes to a nine and a half hour Saturday, and until
   * somebody asks him HSF must not assume either way.
   *
   * No schedule form. No advanced settings. The middle option writes the
   * canonical hard-end fields the optimizer has honoured since 0038, and the
   * day replans the moment it is saved. */
  function openDriverHoursSheet(driverId) {
    var sat = state.todayData && state.todayData.saturday;
    var pf = state.preflight || null;
    /* THE TIME THE QUESTION ASKED ABOUT (5.0H.79G), so "the whole day" is saved
       as an answer to it rather than as nothing. */
    var hoursThing = pf && (pf.things || []).filter(function (x) {
      return x.code === 'DRIVER_HOURS' && x.action && x.action.id === driverId; })[0];
    var until = hoursThing ? hoursThing.action.until : '';
    openSheet({ title: 'What did he say?', okLabel: null, body:
      '<p class="sub">The plan has him out until <strong>' +
        esc((pf && pf.finishes_at) || 'the end of the day') +
        '</strong>.</p>' +
      '<button type="button" class="btn btn--primary btn--big" data-act="hours-allday" ' +
        'data-id="' + esc(driverId) + '"' +
        (until ? ' data-until="' + esc(until) + '"' : '') + '>HE CAN WORK THE WHOLE DAY</button>' +
      '<label class="fld"><span>Or he has to be done by</span>' +
        '<input id="hoursBy" type="time"></label>' +
      '<button type="button" class="btn btn--quiet" data-act="hours-by" ' +
        'data-id="' + esc(driverId) + '">SAVE THAT TIME</button>' +
      '<hr>' +
      '<button type="button" class="btn btn--danger" data-act="hours-cannot" ' +
        'data-id="' + esc(driverId) + '">HE CANNOT WORK SATURDAY</button>' +
      '<p class="sub">Saving replans the day straight away.</p>' });
  }

  /* THE PACKET, RENDERED FOR A PRINTER AND FOR A PERSON HOLDING IT.
   *
   * Everything on this page is a fact somebody has to act on with a pen: an
   * address to drive to, a number to ring, an amount to collect. So nothing is
   * abbreviated, nothing is behind a tap, and nothing is a colour that a black
   * and white printer turns into nothing.
   *
   * A STOP ALREADY FINISHED IS STILL PRINTED. Dropping it would leave a person
   * counting customers against the order Sheet and coming up short; it is
   * marked done instead.
   */
  function packetHtml(p) {
    if (!p) return '';
    if (p.unavailable) {
      return '<p class="note-inline">' + esc(p.unavailable) + '</p>';
    }
    /* COUNT OR NO COUNT ON PAPER (5.0H.81F), from the frozen barn events the
       phone also has. Paper does no arithmetic of its own. */
    var countWords = function (d, n) {
      var e = (d.barn_events || []).filter(function (x) { return Number(x.load_index) === Number(n); })[0];
      if (!e) return '';
      return e.count === 'COUNT'
        ? ' · COUNT' + (e.count_target_pieces ? ' ' + esc(String(e.count_target_pieces)) + ' PIECES' : '')
        : ' · NO COUNT, FILL THE TRUCK';
    };
    var out = '<div class="packet">' +
      '<h2 class="packet-title">Saturday ' + esc(p.date) + '</h2>' +
      '<p class="sub">' + esc(String(p.stops)) +
        (p.stops === 1 ? ' delivery' : ' deliveries') +
        (p.money_expected ? ' · ' + esc(p.money_expected) + ' expected' : '') +
        '</p>' +
      (p.barn && p.barn.address
        ? '<p class="sub">Barn: ' + esc(p.barn.address) + '</p>' : '');

    (p.drivers || []).forEach(function (d) {
      out += '<div class="packet-driver">' +
        '<h3>' + esc(d.driver_name || 'Driver') +
          (d.driver_phone ? ' — ' + esc(d.driver_phone) : '') + '</h3>' +
        '<p class="sub">' + esc(d.truck_name || 'truck not recorded') + ' · ' +
          esc(String((d.stops || []).length)) +
          ((d.stops || []).length === 1 ? ' stop' : ' stops') +
          (d.loads > 1 ? ' · ' + esc(String(d.loads)) + ' loads' : '') + '</p>' +
        (d.loads <= 1 && d.barn_events && d.barn_events.length
          ? '<p class="packet-reload"><strong>LOAD 1' + countWords(d, 1) + '</strong></p>' : '');

      /* THE RELOAD, WHERE IT HAPPENS (5.0H.79G). A two-load day printed as one
         list, so the trip back to the barn was a surprise on paper too. */
      var lastLoad = null;
      (d.stops || []).forEach(function (st) {
        if (d.loads > 1 && st.load && st.load !== lastLoad) {
          out += '<p class="packet-reload"><strong>' +
            (lastLoad === null ? 'LOAD ' + esc(String(st.load))
              : 'BACK TO THE BARN. RELOAD. LOAD ' + esc(String(st.load))) + countWords(d, st.load) +
            '</strong></p>';
          lastLoad = st.load;
        }
        out += '<div class="packet-stop' + (st.already_done ? ' packet-stop--done' : '') + '">' +
          '<p class="packet-stop-head"><strong>' + esc(String(st.stop)) + '. ' +
            esc(st.customer_name || 'Customer') + '</strong>' +
            (st.load ? '  <span class="sub">load ' + esc(String(st.load)) + '</span>' : '') +
            (st.make_good ? '  <span class="sub">MAKE-GOOD</span>' : '') +
            (st.referred_by ? '  <span class="ref-sticker">Referred by ' + esc(String(st.referred_by)) + '</span>' : '') +
            (st.already_done ? '  <span class="sub">ALREADY DELIVERED</span>' : '') +
          '</p>' +
          (st.address ? '<p>' + esc(st.address) + '</p>' : '') +
          (st.phone ? '<p>' + esc(st.phone) + '</p>' : '') +
          '<p>' + esc(st.wood || '') +
            (st.collect !== false && st.amount ? '  —  ' + esc(st.amount) : '') +
            (st.collect !== false && st.pays_by ? ' (' + esc(st.pays_by) + ')' : '') + '</p>' +
          /* NO PAYMENT DUE, IN WORDS A PERSON AT THE DOOR ACTS ON (5.0H.79G). */
          (st.collect === false
            ? '<p><strong>NO PAYMENT DUE.</strong> Do not collect anything.</p>' : '') +
          (st.promised ? '<p><strong>Promised:</strong> ' + esc(st.promised) + '</p>' : '') +
          /* MARKED AS A PREDICTION, ALWAYS. On a manual Saturday this is a
             starting order, not a commitment, and printing it as a time turns
             every ordinary delay into a broken promise. */
          (st.planned_arrival
            ? '<p class="sub">Planned arrival about ' + esc(st.planned_arrival) +
              ' (an estimate, not a promise).</p>' : '') +
          (st.access ? '<p><strong>Access:</strong> ' + esc(st.access) + '</p>' : '') +
          (st.expected_home ? '<p class="sub">Expected home: ' + esc(st.expected_home) + '</p>' : '') +
          (st.notes ? '<p class="sub">' + esc(st.notes) + '</p>' : '') +
          /* SOMEWHERE TO WRITE. The whole point of paper. */
          '<p class="packet-blank">Delivered ______  Collected ______  Notes ______________</p>' +
        '</div>';
      });
      out += '</div>';
    });

    var printedAt = p.generated_at ? new Date(p.generated_at) : null;
    var printedWords = printedAt && !isNaN(printedAt)
      ? printedAt.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : '';
    out += '<p class="sub packet-foot">Printed from HSF ' + esc(printedWords) + '. ' +
      'Anything recorded on paper still has to be entered afterwards — ' +
      'MORE, then RECORD A MANUAL DAY.</p>' +
    '</div>' +
    '<button type="button" class="btn btn--primary btn--big" data-act="packet-print">PRINT THIS</button>';
    return out;
  }

  /* WHO DO I CALL? (5.0H.78)
   *
   * The one screen in HSF that costs real money to open, so nothing opens it
   * for you: it solves Saturday once per person on the list. That is why it is
   * a sheet behind a button rather than a card on TODAY.
   *
   * IT DOES NOT TEXT ANYBODY. It produces the sentence Lyle then says on the
   * phone, and the answer he gets back is recorded through the availability
   * screen like any other answer. A driver's availability is a thing the driver
   * states; this sheet has no standing to state it for them.
   */
  function openContingencySheet() {
    var sat = state.todayData && state.todayData.saturday;
    var date = sat && sat.date;
    if (!date) return;
    openSheet({ title: 'Who can I ask?', okLabel: null, body:
      '<p class="sub">Working out what each phone call would be worth. This takes a few seconds.</p>' +
      '<div id="contBody"></div>' });
    api('/operator/contingency?date=' + encodeURIComponent(date)).then(function (r) {
      var box = el('contBody'); if (!box) return;
      var c = r && r.contingency;
      if (!c) {
        box.innerHTML = '<p class="sub">' +
          esc((r && r.unavailable) || 'Nothing to compare against yet.') + '</p>';
        return;
      }
      box.innerHTML = contingencyHtml(c);
    }).catch(function () {
      var box = el('contBody');
      /* A FAILED WHAT-IF IS NOT A DAY WITHOUT OPTIONS. Saying "nobody can help"
         because a request timed out would be the worst sentence on the screen. */
      if (box) box.innerHTML = '<p class="sub">Could not work that out just now. ' +
        'Try again, or open Saturday and look at the drivers yourself.</p>';
    });
  }

  function contingencyHtml(c) {
    var out = '';
    var b = c.base || {};

    out += '<p class="rowcard-title">As it stands</p>' +
      '<p class="sub">' + esc(String(b.served || 0)) +
        (b.served === 1 ? ' delivery' : ' deliveries') +
        (b.deferred ? ', ' + esc(String(b.deferred)) + ' nobody can take' : '') +
        (b.finish_at ? ' · done about ' + esc(b.finish_at) : '') + '</p>';

    var rescues = c.rescues || [];
    if (rescues.length) {
      out += '<hr><p class="rowcard-title">Calls worth making</p>';
      rescues.forEach(function (s) {
        out += '<div class="rowcard">' +
          '<p class="rowcard-title">' + esc(s.driver_name || 'Driver') + '</p>' +
          '<p class="sub"><strong>' + esc(s.says) + '</strong></p>' +
          (s.question ? '<p class="sub">Ask: "' + esc(s.question) + '"</p>' : '') +
          (s.current_answer === 'NOT_ASKED'
            ? '<p class="sub">He has not been asked yet.</p>'
            : (s.current_answer === 'NO'
                ? '<p class="sub">He said no when he was asked.</p>' : '')) +
          '</div>';
      });
      out += '<button type="button" class="btn btn--primary btn--big" ' +
        'data-act="go-availability">RECORD WHAT HE SAYS</button>';
    } else {
      out += '<hr><p class="sub">No phone call would change this day.</p>';
    }

    var risks = c.risks || [];
    if (risks.length) {
      out += '<hr><p class="rowcard-title">If somebody drops out</p>';
      risks.forEach(function (s) {
        out += '<p class="sub">' + esc(s.says) + '</p>';
      });
    }

    var f = c.staffing_frontier;
    if (f && f.says) {
      out += '<hr><p class="rowcard-title">One driver or two</p>' +
             '<p class="sub">' + esc(f.says) + '</p>';
    }

    /* NO SILENT TRUNCATION, AND TWO DIFFERENT CUTS SAID SEPARATELY. One is the
       display cut; the other is people the engine never solved for at all.
       Reporting only the first would imply the rest were considered and
       rejected. */
    if (c.truncated) {
      out += '<p class="sub">Showing the ' + esc(String((c.scenarios || []).length)) +
        ' that matter most, out of ' + esc(String(c.scenarios_total)) + '.</p>';
    }
    if (c.drivers_not_considered) {
      out += '<p class="sub">' + esc(String(c.drivers_not_considered)) +
        ' other ' + (c.drivers_not_considered === 1 ? 'driver was' : 'drivers were') +
        ' not worked out. Ask them anyway if you want to.</p>';
    }
    if (c.no_truck_on_file) {
      out += '<p class="sub">' + esc(String(c.no_truck_on_file)) +
        (c.no_truck_on_file === 1 ? ' driver has' : ' drivers have') +
        ' no truck on file for this day' +
        ((c.no_truck_examples || []).length
          ? ' (' + esc((c.no_truck_examples || []).join(', ')) +
            (c.no_truck_on_file > (c.no_truck_examples || []).length ? ', and others' : '') + ')'
          : '') +
        ', so HSF cannot say whether asking would help.</p>';
    }
    return out;
  }

  /* CALLING OFF A DELIVERY, AND SAYING WHAT THAT MEANS FOR THE DRIVER.
   *
   * The server has done the hard half of this since 5.0H.21: it cancels the
   * stop in the same batch as the order, and it works out whether a driver is
   * already out holding it. This is the half that was missing — a way to reach
   * it that does not require knowing which dropdown to open.
   *
   * IT ASKS ONCE, in the words of the consequence rather than the words of the
   * database. "Cancel this delivery?" is a question about Saturday; "set status
   * to CANCELED" is a question about a column.
   */
  /* DELETE THIS ORDER (owner 2026-10-08): the server's archive, with a confirm. Money and sent records are never destroyed:
     an order on a route or with money against it is refused by the database in plain words, and the answer is to cancel
     the delivery instead. */
  function deleteOrder(orderId) {
    var o = (state.orders || []).filter(function (x) { return x.id === orderId; })[0];
    var who = (o && o.customer_name) || 'this order';
    openConfirm({
      title: 'Delete this order?',
      body: who + ' comes off every list.',
      detail: 'It is kept in the history, not destroyed, and can be restored. An order that is already on a route or has money ' +
              'against it cannot be deleted: cancel the delivery instead.',
      danger: true,
      confirmLabel: 'DELETE THE ORDER'
    }, function () {
      if (state.online === false) { toast('OFFLINE. Nothing was deleted.'); return; }
      return api('/operator/orders/' + encodeURIComponent(orderId) + '/archive', { method: 'POST',
        body: { reason: 'Deleted by the owner while reviewing, before it was scheduled' } })
        .then(function () { closeSheet(); toast('Deleted. It is kept in the history.'); loadOrders(); if (state.screen === 'today') renderToday(); })
        .catch(function (err) { toast(err && err.message ? err.message : 'That could not be deleted.'); });
    });
  }

  function cancelOrder(orderId) {
    var why = (val('o_cancel_why') || '').trim();
    var o = (state.orders || []).filter(function (x) { return x.id === orderId; })[0];
    var who = (o && o.customer_name) || 'this customer';
    openConfirm({
      title: 'Cancel this delivery?',
      body: who + ' will not get wood on this day.',
      detail: 'It stays in the history so you can see it was booked and called off. ' +
              'This cannot be undone.',
      danger: true,
      confirmLabel: 'CANCEL THE DELIVERY'
    }, function () {
        if (state.online === false) {
          toast('OFFLINE — nothing was sent.');
          return;
        }
        return api('/operator/orders/' + orderId, { method: 'PATCH', body: {
          expected_revision: o ? o.revision : undefined,
          order_status: 'CANCELED',
          cancel_reason: why || 'Cancelled'
        } }).then(function (res) {
          closeSheet();
          var c = res && res.cancellation;
          /* THE DRIVER ALREADY OUT IS THE WHOLE POINT OF SAYING ANYTHING. */
          openInfo(c && c.driver_already_out
            ? 'Cancelled \u2014 ' + ((c && c.driver_name) || 'the driver') + ' is already out'
            : 'Cancelled',
            '<p>' + esc((c && c.what_to_do) || 'The delivery was called off.') + '</p>');
          loadOrders();
        }).catch(function (err) {
          toast(err && err.message ? err.message : 'That did not save.');
        });
    });
  }

  /* WHAT HSF OWES THIS CUSTOMER, ON ONE SHEET (5.0H.74).

     The row has been tappable since 5.0H.73 and nothing happened when you
     tapped it, which is its own small version of the complaint that started
     that pass. It shows the facts a person needs and nothing about the table
     underneath: what is owed, who to, when, what it costs the customer, and
     whether it is on a day yet.

     THE CUSTOMER'S PROMISE AND THE PLANNING NUMBER ARE NOT THE SAME SENTENCE.
     "220 large sticks" is what was agreed. The Junior-equivalent is arithmetic
     HSF does to load a truck, and is shown as that, underneath, in smaller
     words. Nobody was ever promised 1.05 Juniors. */
  function openRecoverySheet(id) {
    var r = (state.recoveries || []).filter(function (x) {
      return x.service_recovery_id === id; })[0];
    if (!r) {
      /* A SCHEDULED MAKE-GOOD IS NO LONGER ITS OWN CARD (5.0H.76), so the
         sheet is opened from the delivery instead and the facts are read off
         that order. */
      var o = (state.orders || []).filter(function (x) {
        return x.service_recovery_id === id; })[0];
      if (!o) { toast('That make-up delivery is not on the list now \u2014 it may already be done.'); return; }
      r = { service_recovery_id: id, customer_name: o.customer_name,
            what: o.recovery_what, reason: o.recovery_reason,
            pricing_treatment: o.recovery_pricing_treatment,
            requested_date: o.planned_date || o.requested_date,
            scheduled: true, charge_display: o.amount_due_display };
    }
    var free = r.pricing_treatment === 'COMPLIMENTARY';
    openSheet({ title: 'Make-up delivery', okLabel: null, body:
      '<p class="rowcard-title">' + esc(r.customer_name || 'Customer not linked') + '</p>' +
      '<p class="sub">What we owe: <strong>' + esc(r.what) + '</strong></p>' +
      '<p class="sub">Why: ' + esc(r.reason) + '</p>' +
      (r.original_date ? '<p class="sub">Original delivery: ' + esc(r.original_date) + '</p>' : '') +
      /* Only once it is a fact. While it is still being decided, the question below is the
         place to answer it, and saying "not decided" above the form that decides it is noise. */
      (r.scheduled
        ? '<p class="sub">Price to the customer: <strong>' +
            (free ? 'FREE' : (r.charge_display ? '$' + esc(r.charge_display) : 'not decided')) +
          '</strong></p>'
        : '') +
      /* ONE DECISION, ONE ACTION (CL1.1).
         Scheduling a make-good used to ask twice: a date behind one button and a price behind a
         standalone SAVE THE PRICE, with nothing making a person do them in the right order, and
         the order mattered. Now the day and what the customer pays are one form and one tap, and
         the amount box only exists when an amount is what you chose. */
      (r.scheduled
        ? '<p class="sub"><strong>Scheduled:</strong> ' + esc(satDateWords(r.requested_date) || r.requested_date || 'on the day') + '</p>' +
          '<p class="sub"><strong>Customer pays:</strong> ' +
            (free ? 'FREE' : (r.charge_display ? '$' + esc(r.charge_display) : 'not decided')) + '</p>' +
          '<p class="sub">It is a delivery on the route like any other.</p>'
        : '<label class="fld"><span>Which day should it go on?</span>' +
            '<input id="recDate" type="date" value="' + esc(r.requested_date || '') + '"></label>' +
          '<label class="fld"><span>What should the customer pay?</span>' +
            '<select id="recPrice" data-act="recovery-price-change">' +
              '<option value="COMPLIMENTARY"' + (free ? ' selected' : '') + '>Free to customer</option>' +
              '<option value="STANDARD">Standard price</option>' +
              '<option value="CUSTOM_PRICE">Custom amount</option>' +
            '</select></label>' +
          '<label class="fld" id="recAmountRow" hidden><span>Amount the customer pays</span>' +
            '<input id="recAmount" type="text" inputmode="decimal" placeholder="for example 120"></label>' +
          '<button type="button" class="btn btn--primary" data-act="recovery-schedule" ' +
            'data-id="' + esc(id) + '">SCHEDULE MAKE-GOOD</button>' +
          '<p class="sub">HSF works out what it takes up in the truck from the ' +
            'piece count and the current Junior size. You do not have to.</p>') +
      /* THREE DIFFERENT THINGS, AND THEY MUST NOT LOOK ALIKE (5.0H.76).
         Moving it keeps the promise. Taking it off the day keeps the promise.
         Cancelling it ends the promise, needs a reason, and is the only one
         styled as the rare, destructive action it is. */
      '<hr>' +
      (r.scheduled || r.requested_date
        ? '<label class="fld"><span>Move it to another day</span>' +
            '<input id="recMove" type="date" value="' + esc(r.requested_date || '') + '"></label>' +
          '<button type="button" class="btn btn--quiet" data-act="recovery-move" ' +
            'data-id="' + esc(id) + '">MOVE TO THAT DAY</button>' +
          '<button type="button" class="btn btn--quiet" data-act="recovery-unschedule" ' +
            'data-id="' + esc(id) + '">TAKE IT OFF THE DAY</button>' +
          '<p class="sub">Taking it off the day does not cancel it. HSF still owes ' +
            'the delivery and it goes back on the list.</p>'
        : '') +
      /* SETTLED ANOTHER WAY (CL1). Until this pass the only way out of a case was CANCEL, which
         says HSF no longer owes the delivery — false for a customer who was talked to, credited,
         or who never needed anything. Settling it is not cancelling it, so it is not styled like
         it, and it is what lets that customer be followed up and asked for a review again. */
      '<label class="fld"><span>Settled another way?</span>' +
        '<select id="recResolution">' +
          '<option value="RESOLVED_WITH_CUSTOMER">Resolved with customer</option>' +
          '<option value="REFUND_OR_CREDIT">Refunded or credited them instead</option>' +
          '<option value="NO_ACTION_NEEDED">Looked at it, nothing was owed</option>' +
        '</select></label>' +
      '<label class="fld"><span>Anything worth remembering</span>' +
        '<input id="recResolveNote" type="text" placeholder="optional"></label>' +
      '<button type="button" class="btn" data-act="recovery-resolve" ' +
        'data-id="' + esc(id) + '">MARK IT SETTLED</button>' +
      '<p class="sub">A make-up delivery that actually went out closes itself. This is for the ' +
        'times it was settled some other way.</p>' +
      '<hr>' +
      '<label class="fld"><span>Why is HSF no longer doing this?</span>' +
        '<input id="recCancelReason" type="text" placeholder="only needed to cancel"></label>' +
      '<button type="button" class="btn btn--danger" data-act="recovery-cancel" ' +
        'data-id="' + esc(id) + '">CANCEL THIS MAKE-UP</button>' });
  }

  /* ---------- THE DAY'S MONEY (MB1) ----------------------------------------

     Six questions in the owner's own order, and one action at a time. No ratios, no profit
     line: HSF does not know every cost it has, and a confident wrong number is worse than
     none. A figure nobody counted is never printed as money — it is printed as a delivery
     nobody has a figure for. */
  function dmMoney(c) { return '$' + (Math.max(0, Number(c || 0)) / 100).toFixed(2); }

  function loadDayMoney(date) {
    var body = el('dmBody');
    if (!body) return;
    api('/operator/day-money?date=' + encodeURIComponent(date)).then(function (r) {
      state.dayMoney = r || null;
      paintDayMoney();
    }).catch(function () {
      var b = el('dmBody');
      if (b) b.innerHTML = '<p class="empty">That did not load.</p>';
    });
  }

  /* THE SUMMARY: collected, still owed, cash to bank. Three figures from the one day-money answer, one sentence, one action. A figure HSF
     does not have says "not known", never $0. */
  function paintMoneySummary() {
    var box = el('moneySummary');
    if (!box) return;
    var d = state.dayMoney;
    var title = '<h2 class="ms-day">' + esc(satDateWords(moneyDate())) + '</h2>';
    if (!d) { box.innerHTML = title + '<p class="empty">That did not load.</p>'; return; }
    if (!d.open || !d.open.deliveries) {
      box.innerHTML = title + '<p class="ms-quiet">No deliveries to count money for on this day.</p>';
      return;
    }
    var c = d.customer || null;
    var fig = function (label, cents, cls) {
      return '<div class="ms-fig' + (cls ? ' ' + cls : '') + '"><span class="ms-label">' + label + '</span><strong class="ms-num">' +
        (cents === null || cents === undefined ? 'not known' : dmMoney(cents)) + '</strong></div>';
    };
    /* ONE SERVER FIGURE (5.0H.119.1): "Cash to bank" and "accounted for" are the server's own summary, which counts cash in
       the house AND cash counted in that nobody has placed. Nothing here adds or compares them again. */
    var sm = d.summary || {};
    var bank = Number(sm.cash_to_bank_cents || 0);
    var inHouse = Number(sm.cash_to_bank_in_house_cents || 0);
    var unplaced = Number(sm.cash_to_bank_unplaced_cents || 0);
    var allIn = !!sm.accounted_for;
    var action = inHouse > 0
      ? '<button type="button" class="btn btn--primary btn--big" data-primary-when-alone="1" data-act="dm-deposit">DEPOSIT ' + esc(dmMoney(inHouse)) + '</button>'
      : unplaced > 0
      ? '<button type="button" class="btn btn--primary btn--big" data-primary-when-alone="1" data-act="truth-review">SAY WHERE THE CASH IS</button>'
      : '<button type="button" class="btn ' + (allIn ? 'btn--quiet' : 'btn--primary btn--big') + '"' + (allIn ? '' : ' data-primary-when-alone="1"') + ' data-act="day-review" data-date="' + esc(d.date) + '">CLOSE OUT</button>';
    box.innerHTML = title +
      '<div class="ms-figs">' + fig('Collected', c ? c.received_cents : null) + fig('Still owed', c ? c.outstanding_cents : null) +
        fig('Cash to bank', bank) + '</div>' +
      '<p class="ms-line">' + (allIn ? '\u2713 ' : '') + esc(sm.line || '') + '</p>' +
      action +
      '<button type="button" class="btn btn--quiet btn--sm ms-paid" data-act="go-paid">HOW CUSTOMERS PAID</button>';
    syncMoneyPrimary();
  }
  /* ONE PRIMARY ACTION ON THE SCREEN (a styling rule: demote, never remove): when the "Needs attention" card has its REVIEW, that is the
     one thing to do and the summary's action is drawn dark; on its own, the summary's action leads. */
  function syncMoneyPrimary() {
    var s = el('moneySummary'); if (!s) return;
    var truth = el('truthBody') && el('truthBody').querySelector('.btn--primary');
    [].forEach.call(s.querySelectorAll('[data-primary-when-alone]'), function (b) {
      b.classList.toggle('btn--primary', !truth); b.classList.toggle('btn--dark', !!truth);
    });
  }

  function paintDayMoney() {
    paintMoneySummary();
    var b = el('dmBody');
    var d = state.dayMoney;
    if (!b) return;
    if (!d) { b.innerHTML = '<p class="empty">That did not load.</p>'; return; }
    if (!d.open || !d.open.deliveries) {
      b.innerHTML = '<p class="empty">No deliveries to count money for on this day.</p>';
      return;
    }
    var o = d.open;
    var lines = [];
    /* RED IS FOR WHAT IS WRONG, NOT FOR EVERY FIGURE. Money still out is ordinary work and
       reads as a sentence; only money nobody can account for is coloured. */
    lines.push('<div class="kv"><dt>HSF money</dt><dd>' +
      (d.summary && d.summary.accounted_for ? '\u2713 all accounted for'
        : esc((d.summary && d.summary.line) || d.words.open_short || d.words.open)) + '</dd></div>');
    lines.push('<div class="kv"><dt>Cash to deposit</dt><dd>' +
      (d.cash.to_deposit_cents > 0 ? dmMoney(d.cash.to_deposit_cents) : 'nothing waiting') + '</dd></div>');
    if (d.cash.not_banked_cents > 0) {
      lines.push('<div class="kv"><dt>Cash counted, not banked</dt><dd><span class="err">' + dmMoney(d.cash.not_banked_cents) +
        '</span> \u00b7 say where it is under Needs attention</dd></div>');
    }
    var owedPeople = (d.drivers || []).filter(function (x) { return (x.owed_cents || 0) > (x.paid_cents || 0); });
    var owedCents = owedPeople.reduce(function (n, x) { return n + ((x.owed_cents || 0) - (x.paid_cents || 0)); }, 0);
    var needHours = (d.drivers || []).filter(function (x) { return x.pay_state === 'HOURS_NEED_REVIEW'; });
    lines.push('<div class="kv"><dt>Driver pay</dt><dd>' +
      (needHours.length
        ? '<span class="err">' + needHours.length + (needHours.length === 1 ? ' person\u2019s hours need review' : ' people\u2019s hours need review') + '</span>'
        : owedPeople.length
          ? owedPeople.length + (owedPeople.length === 1 ? ' person' : ' people') + ' \u00b7 ' + dmMoney(owedCents)
          : 'nobody is waiting on money') + '</dd></div>');
    lines.push('<div class="kv"><dt>Unknown</dt><dd>' +
      (o.unknown_collection_deliveries
        ? o.unknown_collection_deliveries + (o.unknown_collection_deliveries === 1
            ? ' delivery with no collected figure' : ' deliveries with no collected figure')
        : 'nothing') + '</dd></div>');

    /* One primary action, chosen by what is actually in the way. */
    var actions = '';
    if (d.cash.to_deposit_cents > 0) {
      actions += '<button type="button" class="btn btn--primary" data-act="dm-deposit">DEPOSIT ' +
        esc(dmMoney(d.cash.to_deposit_cents)) + '</button>';
    }
    actions += '<button type="button" class="btn' + (d.cash.to_deposit_cents > 0 ? '' : ' btn--primary') +
      '" data-act="day-review" data-date="' + esc(d.date) + '">CLOSE OUT</button>';

    var people = (d.drivers || []).map(function (x) {
      var rows = [];
      rows.push('<div class="kv"><dt>Business cash to return</dt><dd>' +
        (x.cash_to_return_cents > 0 ? dmMoney(x.cash_to_return_cents)
          : x.cash_uncounted_deliveries
            ? '<span class="err">' + x.cash_uncounted_deliveries +
              (x.cash_uncounted_deliveries === 1 ? ' delivery' : ' deliveries') + ' with no counted figure</span>'
            : '\u2713 nothing out') + '</dd></div>');
      if (x.tips_hsf_holds_cents > 0) {
        rows.push('<div class="kv"><dt>Tip money HSF holds for him</dt><dd>' + dmMoney(x.tips_hsf_holds_cents) +
          '</dd></div><p class="sub">His money, not revenue and not an expense. HSF owes him only this part.</p>');
        if (x.tips_cash_kept_cents > 0) {
          rows.push('<div class="kv"><dt>Tips kept by driver (cash)</dt><dd>' + dmMoney(x.tips_cash_kept_cents) + '</dd></div>');
        }
      } else if (x.tips_kept_cents > 0) {
        rows.push('<div class="kv"><dt>Tips he keeps</dt><dd>' + dmMoney(x.tips_kept_cents) + '</dd></div>');
      }
      rows.push('<div class="kv"><dt>Hours</dt><dd>' +
        (x.hours && x.hours.minutes !== null
          ? Math.floor(x.hours.minutes / 60) + 'h ' + (x.hours.minutes % 60) + 'm'
          : '<span class="err">need review</span>') + '</dd></div>');
      if (x.hours && x.hours.needs_review) {
        rows.push('<p class="sub">' + esc(x.hours.why || '') + '</p>');
      }
      if (x.bonus_cents > 0) {
        rows.push('<div class="kv"><dt>Review bonuses</dt><dd>' + dmMoney(x.bonus_cents) + '</dd></div>');
      }
      if (x.referral_bonus_cents > 0) {
        rows.push('<div class="kv"><dt>Referral bonus' + (x.referral_bonus_count > 1 ? ' (' + x.referral_bonus_count + ' orders)' : '') + '</dt><dd>' +
          dmMoney(x.referral_bonus_cents) + '</dd></div>');
      }
      if (x.bonus_advisory > 0) {
        rows.push('<p class="sub">' + x.bonus_advisory + ' older review bonus' +
          (x.bonus_advisory === 1 ? '' : 'es') + ' to check before paying \u2014 HSF has no record either way.</p>');
      }
      /* A PART-PAYMENT IS NOT A PAYMENT IN FULL (data-repair-1, D): what has been paid so far is its own line. */
      if (x.pay_state === 'PART_PAID') {
        rows.push('<div class="kv"><dt>Paid so far</dt><dd><span class="err">PART PAID</span> ' + dmMoney(x.paid_cents) +
          ' of ' + dmMoney(x.owed_cents) + '</dd></div>');
      }
      rows.push('<div class="kv"><dt>HSF owes</dt><dd>' +
        (x.pay_state === 'PAID' ? '\u2713 paid' + (x.paid_method ? ' by ' + esc(String(x.paid_method).toLowerCase()) : '')
          : x.owed_cents === null ? '<span class="err">cannot work it out yet</span>'
          : dmMoney(Math.max(0, (x.owed_cents || 0) - (x.paid_cents || 0)))) + '</dd></div>');
      var act = x.pay_state === 'HOURS_NEED_REVIEW'
        ? '<button type="button" class="btn" data-act="dm-hours" data-driver="' + esc(x.driver_id) +
            '" data-date="' + esc(d.date) + '">ENTER HOURS</button>'
        : x.pay_state === 'PART_PAID'
          ? '<button type="button" class="btn" data-act="pay-person" data-id="' + esc(x.comp_id || '') + '">PAY THE REST</button>'
          /* PAYING IS ON THE CLOSE-OUT (owner 2026-10-12): the hours, the text to send and PAID are on its Drivers step. The old
             MARK PAID stays, demoted (a styling rule: demote the old button, never remove it), for a payment made another way. */
          : (x.pay_state === 'READY_TO_PAY' || x.pay_state === 'PAY_NOT_CALCULATED')
            ? '<button type="button" class="btn" data-act="day-review" data-step="drivers" data-date="' + esc(d.date) + '">PAY ON THE CLOSE-OUT</button>' +
              (x.pay_state === 'READY_TO_PAY' ? '<button type="button" class="btn btn--quiet btn--sm" data-act="pay-person" data-id="' + esc(x.comp_id || '') + '">MARK PAID</button>' : '')
            : '';
      /* CORRECT RECORD (data-repair-1): quiet, on the driver's own line. It never replaces the action above. */
      act += '<button type="button" class="btn btn--quiet btn--sm" data-act="repair-driver" data-driver="' + esc(x.driver_id) +
        '" data-date="' + esc(d.date) + '" data-name="' + esc(x.driver_name || '') + '">CORRECT RECORD</button>';
      return '<section class="card"><h3>' + esc(x.driver_name || 'Driver') + '</h3>' +
        rows.join('') + (act ? '<div class="rowcard-actions">' + act + '</div>' : '') + '</section>';
    }).join('');

    b.innerHTML = lines.join('') +
      '<div class="rowcard-actions">' + actions + '</div>' +
      (people ? '<h3 class="h">Each driver</h3>' + people : '') +
      '<p class="sub">Tips are the driver\u2019s money and are never part of an HSF figure. ' +
      esc(d.position && d.position.basis ? d.position.basis : '') + '</p>';
  }

  /* Hours HSF could not work out are typed once, by a person, and recorded as stated. */
  function openHoursSheet(driverId, date) {
    openSheet({ title: 'Hours worked', okLabel: null, body:
      '<p class="sub">HSF has no usable start and end for this day, so nobody can be paid from ' +
        'what the app recorded. What you enter is kept as your statement, not as a measurement.</p>' +
      '<label class="fld"><span>Hours worked</span>' +
        '<input id="dmHours" type="text" inputmode="decimal" placeholder="for example 6.5"></label>' +
      '<div id="dmHoursExtra"></div>' +
      '<button type="button" class="btn btn--primary" data-act="dm-hours-save" ' +
        'data-driver="' + esc(driverId) + '" data-date="' + esc(date) + '" ' +
        'data-key="hrs-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) + '">RECORD THE HOURS</button>' +
      dontKnowHtml() });
  }

  /* MARKING SOMEBODY PAID IS A STATEMENT ABOUT THE WORLD, so it is a sheet with a method on it rather than
     a one-tap toggle. The default amount is what is owed, because that is what usually happened; a different
     amount is allowed and then it has to say why, so the difference is a decision on the record rather than a
     discrepancy somebody finds in March.

     PAID IN PARTS (data-repair-1, D). The sheet opens with the truth for that driver and day (owed, paid so
     far, still owed). A part-payment reads PART PAID, never paid in full; the next payment is for what is still
     owed, and no more. Each payment is its own record with its own key, minted when the sheet opens, so a lost
     reply and a second tap are one payment. */
  function openPaySheet(compensationId) {
    return api('/operator/back-office?view=pay-truth&compensation_id=' + encodeURIComponent(compensationId)).then(function (r) {
      var t = (r && r.truth) || {};
      var partial = t.state === 'PART_PAID';
      openRepairSheet({
        kind: 'PARTIAL_PAY', title: partial ? 'Pay the rest' : 'Mark paid',
        confirmLabel: 'RECORD THE PAYMENT', reasonOptional: true,
        reasonLabel: 'Why is it a different amount? (only if it is)',
        fieldsHtml:
          selectHtml('payMethod', 'How was it paid?', 'VENMO', [
            { value: 'VENMO', label: 'Venmo' }, { value: 'CASH', label: 'Cash' }, { value: 'CHECK', label: 'Check' },
            { value: 'ZELLE', label: 'Zelle' }, { value: 'OTHER', label: 'Other' }]) +
          fieldHtml('payAmount', partial ? 'Amount ($), up to what is still owed' : 'Amount ($), if it was not the amount owed',
            partial ? (Number(t.remaining_cents || 0) / 100).toFixed(2) : '',
            { inputmode: 'decimal', placeholder: partial ? '' : 'leave blank for the full amount' }),
        inputs: function () {
          var o = { compensation_id: compensationId, method: val('payMethod') };
          var a = val('payAmount');
          if (a) o.amount = a;
          return o;
        },
        done: function (d) {
          return d.replayed ? 'That payment was already recorded. Nothing was paid twice.'
            : (d.status === 'PAID' ? 'Recorded. Paid in full.' : 'Recorded. $' + d.still_owed_display + ' is still owed.');
        },
        after: function () { closeSheet(); refreshMoneyScreens(); }
      });
    }).catch(function (e) { toast((e && e.message) || 'That did not load.'); });
  }

  /* ---------- CORRECT RECORD (data-repair-1) ----------

     Four owner repairs that leave the evidence alone: move a past sale to the right customer, correct a tip
     (up or down), re-file a record that was stored on the wrong day, and pay a driver in parts. Each is a
     QUIET control on the screen where the record is shown (there is no admin centre), and each opens the same
     sheet: what it is now, what it will be, what that means for the money, why, and one CONFIRM.

     The sheet decides nothing. Every figure, refusal and warning is the server's: it asks
     /api/operator/data-repair for a PREVIEW (nothing is written) each time a field changes, and CONFIRM sends
     the same inputs again with a write_key minted when the sheet opened, so a lost reply and a second tap are
     one repair. CONFIRM stays off until the server says it can be done, and until every warning it raised has
     been ticked. */
  function repairKey(kind) {
    return 'rp-' + String(kind).toLowerCase().replace(/_/g, '') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  }
  function rpRows(rows) {
    return (rows || []).length
      ? '<dl class="rp-kv">' + rows.map(function (r) {
          return '<dt>' + esc(r.label) + '</dt><dd>' + esc(r.value) + '</dd>';
        }).join('') + '</dl>'
      : '';
  }
  function refreshMoneyScreens() {
    if (el('revBody')) loadRevenue();
    if (el('dmBody')) loadDayMoney(moneyDate());
    if (el('payBody') || el('backOfficeBody')) loadBackOffice();
    if (el('truthBody')) loadMoneyTruth();
    if (state.screen === 'today') renderToday({ quiet: true });
  }

  function openRepairSheet(cfg) {
    var key = repairKey(cfg.kind);
    var last = null, seq = 0, timer = null, back = null;
    function acks() {
      return Array.prototype.slice.call(back.querySelectorAll('[data-rp-ack]'));
    }
    function sync() {
      var ok = back.querySelector('[data-sheet-ok]');
      if (!ok) return;
      var ready = !!(last && last.can_commit) && acks().every(function (c) { return c.checked; });
      ok.disabled = !ready;
    }
    function paint(d) {
      var box = back.querySelector('#rpPreview');
      if (!box) return;
      var h = '';
      if (d.refusal) h += '<p class="err rp-refusal">' + esc(d.refusal.message) + '</p>';
      if ((d.now || []).length) h += '<h3 class="rp-h">Now</h3>' + rpRows(d.now);
      if ((d.will_be || []).length) h += '<h3 class="rp-h">It will be</h3>' + rpRows(d.will_be);
      var notes = (d.consequence || []);
      if (notes.length) {
        h += '<h3 class="rp-h">What it means</h3><ul class="tight">' + notes.map(function (n) {
          return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>';
      }
      (d.warnings || []).forEach(function (w) { h += '<p class="note-inline">' + esc(w) + '</p>'; });
      box.innerHTML = h || '<p class="sub">Fill in the details above to see what will change.</p>';
      var keep = {};
      acks().forEach(function (c) { keep[c.getAttribute('data-rp-ack')] = c.checked; });
      var ab = back.querySelector('#rpAck');
      ab.innerHTML = (d.needs_ack || []).map(function (a) {
        return '<label class="rp-ack"><input type="checkbox" data-rp-ack="' + esc(a.code) + '"' +
          (keep[a.code] ? ' checked' : '') + '> <span>' + esc(a.text) + '</span></label>';
      }).join('');
      sync();
    }
    function refresh() {
      var mine = ++seq;
      var b = cfg.inputs();
      b.kind = cfg.kind; b.reason = val('rpReason');
      api('/operator/data-repair', { method: 'POST', body: b }).then(function (d) {
        if (mine !== seq) return;
        last = d; paint(d);
      }).catch(function (e) {
        if (mine !== seq) return;
        last = null;
        var box = back.querySelector('#rpPreview');
        if (box) box.innerHTML = '<p class="err">' + esc((e && e.message) || 'That did not load.') + '</p>';
        sync();
      });
    }
    function later() { clearTimeout(timer); timer = setTimeout(refresh, 250); }

    back = openSheet({
      title: cfg.title, subtitle: cfg.subtitle || null, okLabel: cfg.confirmLabel || 'CONFIRM',
      /* CONFIRM sits at the end of the content, not on a bar that floats over it: the owner reads what it
         means before the button that does it, and a long preview never folds a field under the bar. */
      staticActions: true,
      body: '<div id="rpFields">' + (cfg.fieldsHtml || '') + '</div>' +
        '<div id="rpPreview" class="rp" aria-live="polite"><p class="sub">Checking…</p></div>' +
        fieldHtml('rpReason', cfg.reasonLabel || 'Why? (kept with the record)', '', { req: !cfg.reasonOptional }) +
        '<div id="rpAck"></div>',
      onSave: function () {
        if (!last || !last.can_commit) return Promise.reject(new Error('Look at what will change first.'));
        var b = cfg.inputs();
        b.kind = cfg.kind; b.reason = val('rpReason'); b.confirm = true; b.write_key = key;
        b.preview_fingerprint = last.fingerprint;
        b.ack = acks().filter(function (c) { return c.checked; }).map(function (c) { return c.getAttribute('data-rp-ack'); });
        return api('/operator/data-repair', { method: 'POST', body: b }).then(function (r) {
          toast(cfg.done ? cfg.done(r) : 'Done.');
          if (cfg.after) cfg.after(r);
        });
      }
    });
    ['input', 'change'].forEach(function (evt) {
      back.addEventListener(evt, function (e) {
        var n = e.target;
        if (n && n.hasAttribute && n.hasAttribute('data-rp-ack')) { sync(); return; }
        later();
      });
    });
    sync();
    refresh();
    return back;
  }

  /* A. THE PAST SALE ON THE WRONG CUSTOMER */
  function openMoveSaleSheet(entryId) {
    return api('/operator/data-repair', { method: 'POST', body: { kind: 'MOVE_PAST_SALE', entry_id: entryId } }).then(function (d) {
      if (d.refusal) { toast(d.refusal.message); return; }
      var cands = (d.context && d.context.candidates) || [];
      var entry = (d.context && d.context.entry) || {};
      openRepairSheet({
        kind: 'MOVE_PAST_SALE', title: 'Correct this sale',
        subtitle: 'The sale is not deleted or recreated. Only who it belongs to changes, and the old answer is kept.',
        confirmLabel: 'CONFIRM',
        fieldsHtml:
          selectHtml('rpTarget', 'Who was it really for?', '', [{ value: '', label: 'Choose…' },
            { value: 'NONE', label: 'No order (a stand-alone sale)' }].concat(cands.map(function (c) {
              return { value: c.order_id, label: c.label }; }))) +
          '<div id="rpNameRow" hidden>' + fieldHtml('rpName', 'Name on the sale (optional)', entry.customer_name || '') + '</div>',
        inputs: function () {
          var t = val('rpTarget');
          var row = el('rpNameRow');
          if (row) row.hidden = t !== 'NONE';
          if (t === 'NONE') return { entry_id: entryId, target_none: true, target_customer_name: val('rpName') };
          return t ? { entry_id: entryId, target_order_id: t } : { entry_id: entryId };
        },
        done: function (r) { return r.replayed ? 'Already done. Nothing changed twice.' : 'Moved. The money totals did not change.'; },
        after: function () { refreshMoneyScreens(); }
      });
    }).catch(function (e) { toast((e && e.message) || 'That did not load.'); });
  }

  /* B. A TIP TYPED WRONG */
  function openTipSheet(stopId) {
    return api('/operator/data-repair', { method: 'POST', body: { kind: 'TIP', route_stop_id: stopId } }).then(function (d) {
      if (d.refusal) { toast(d.refusal.message); return; }
      var c = (d.context) || {};
      var who = String(c.driver_name || 'the driver').split(/\s+/)[0];
      openRepairSheet({
        kind: 'TIP', title: 'Correct the tip',
        subtitle: 'A tip is the driver’s money. His own report is kept; this adds a correction beside it.',
        confirmLabel: 'CONFIRM',
        fieldsHtml:
          fieldHtml('rpTip', 'What the tip really was ($)', '', { inputmode: 'decimal', placeholder: 'for example 10 or 0' }) +
          selectHtml('rpGot', 'How much of the tip does ' + who + ' already have?', '', [
            { value: '', label: 'Choose…' },
            { value: 'NONE', label: 'None of it' },
            { value: 'ALL', label: 'All of ' + rpMoneyJs(c.tip_cents) + ' (kept at the door)' },
            { value: 'AMOUNT', label: 'Some of it (type how much)' }]) +
          '<div id="rpGotRow" hidden>' + fieldHtml('rpGotAmt', 'Amount he has ($)', '', { inputmode: 'decimal' }) + '</div>',
        inputs: function () {
          var g = val('rpGot');
          var row = el('rpGotRow');
          if (row) row.hidden = g !== 'AMOUNT';
          var o = { route_stop_id: stopId };
          if (val('rpTip') !== '') o.new_tip = val('rpTip');
          if (g === 'AMOUNT') { if (val('rpGotAmt') !== '') o.driver_received = val('rpGotAmt'); }
          else if (g) o.driver_received = g;
          return o;
        },
        done: function (r) {
          return r.replayed ? 'Already done. Nothing changed twice.'
            : (r.balance_open ? 'Tip corrected. The balance is on your list until you settle it.' : 'Tip corrected.');
        },
        after: function () { refreshMoneyScreens(); }
      });
    }).catch(function (e) { toast((e && e.message) || 'That did not load.'); });
  }
  function rpMoneyJs(c) { return '$' + (Math.abs(Number(c) || 0) / 100).toFixed(2); }

  /* B (cont.). THE BALANCE A CORRECTED TIP LEFT */
  function openSettleSheet(correctionId) {
    openRepairSheet({
      kind: 'TIP_SETTLE', title: 'Settle this tip balance',
      subtitle: 'This records that the money moved. It does not pay or collect anything.',
      confirmLabel: 'CONFIRM',
      reasonLabel: 'How was it settled? (kept with the record)',
      fieldsHtml: '',
      inputs: function () { return { correction_id: correctionId }; },
      done: function (r) { return r.replayed ? 'Already settled.' : 'Settled. It is off your list.'; },
      after: function () { refreshMoneyScreens(); }
    });
  }

  /* C. A RECORD FILED ON THE WRONG DAY */
  function openWrongDaySheet(eventId, day) {
    return api('/operator/data-repair', { method: 'POST', body: { kind: 'WRONG_DAY', entity_id: eventId, corrected_day: day || undefined } }).then(function (d) {
      if (d.refusal && !d.now) { toast(d.refusal.message); return; }
      var ctx = d.context || {};
      openRepairSheet({
        kind: 'WRONG_DAY', title: 'Put this record on the right day',
        subtitle: 'The record and its time are never edited. This adds a row saying which day it belongs to.',
        confirmLabel: 'CONFIRM',
        fieldsHtml: fieldHtml('rpDay', 'The day it really happened', day || ctx.happened_on || '', { type: 'date' }),
        inputs: function () { return { entity_id: eventId, corrected_day: val('rpDay') || undefined }; },
        done: function (r) { return r.replayed ? 'Already done. Nothing changed twice.' : 'Filed under the right day. The original is kept.'; },
        after: function () { refreshMoneyScreens(); }
      });
    }).catch(function (e) { toast((e && e.message) || 'That did not load.'); });
  }

  /* THE CORRECT RECORD CONTROL ON A DRIVER'S PAY LINE: a pick-one sheet of what can be corrected there. */
  function openRepairPicker(driverId, date, name) {
    var q = { driver_id: driverId, date: date };
    return Promise.all([
      api('/operator/data-repair', { method: 'POST', body: { kind: 'TIP', driver_id: driverId, date: date } }),
      api('/operator/data-repair', { method: 'POST', body: { kind: 'WRONG_DAY', driver_id: driverId, date: date } })
    ]).then(function (res) {
      var tips = ((res[0].context || {}).candidates) || [];
      var days = ((res[1].context || {}).candidates) || [];
      var who = String(name || 'this driver').split(/\s+/)[0];
      var body = '';
      if (tips.length) {
        body += '<h3 class="rp-h">A tip</h3>' + tips.map(function (c) {
          return '<button type="button" class="btn btn--quiet rp-pick" data-act="repair-tip" data-id="' + esc(c.route_stop_id) + '">' +
            esc(c.customer_name || 'Customer') + ' · tip ' + esc(rpMoneyJs(c.tip_cents)) + '</button>';
        }).join('');
      }
      if (days.length) {
        body += '<h3 class="rp-h">A record on the wrong day</h3>' + days.map(function (c) {
          return '<button type="button" class="btn btn--quiet rp-pick" data-act="repair-day" data-id="' + esc(c.id) +
            '" data-date="' + esc(c.happened_on || date) + '">' + esc(c.words) + '</button>';
        }).join('');
      }
      openSheet({ title: 'Correct a record for ' + who, subtitle: 'Nothing is edited. Each correction is added beside the original.',
        okLabel: null, staticActions: true,
        body: body || '<p class="sub">There is nothing here to correct for ' + esc(who) + ' on this day.</p>' });
    }).catch(function (e) { toast((e && e.message) || 'That did not load.'); });
  }

  /* I HAVE IT IS THE RECEIPT (DP1). One tap moves the cash to the house AND counts the payment in at
     the amount the driver reported; there is no second, typed confirmation of the same money. When
     the driver reported no figure, the one thing HSF cannot know is asked, with what the customer
     owed filled in. A different amount than reported is still one typed confirmation on
     MONEY → Needs attention, as before. */
  function cashReceivedDone(r) {
    var d = r || {};
    toast(d.already ? 'Already recorded. Nothing changed.'
      : ((d.amount_display ? '$' + d.amount_display + ' ' : '') +
        (d.payment_verified ? 'counted in.' : 'recorded as received.')));
    loadBackOffice();
    if (el('dmBody')) loadDayMoney(moneyDate());
    if (el('truthBody')) loadMoneyTruth();
  }
  function confirmCashReceived(custodyId) {
    return api('/operator/back-office', { method: 'POST', body: {
      custody: { settle: custodyId, to: 'OWNER' } } }).then(cashReceivedDone).catch(function (e) {
      var err = e && e.payload && e.payload.error;
      if (!err || err.code !== 'AMOUNT_NEEDED') { toast('That did not save.'); return; }
      var owed = err.expected_cents;
      openSheet({
        title: 'How much did you get?',
        subtitle: 'The driver did not say how much he collected. This is what the customer owed.',
        okLabel: 'I HAVE THIS MUCH',
        focus: '#cashAmt',
        body: fieldHtml('cashAmt', 'Cash in your hand ($)',
          owed ? (Number(owed) / 100).toFixed(2) : '', { inputmode: 'decimal' }) + dontKnowHtml(),
        onSave: function () {
          var raw = String(val('cashAmt') || '').replace(/[$,\s]/g, '');
          if (!/^\d+(\.\d{1,2})?$/.test(raw) || !(Number(raw) > 0)) return Promise.reject(new Error('Type the amount, like 295 or 200.50.'));
          return api('/operator/back-office', { method: 'POST', body: {
            custody: { settle: custodyId, to: 'OWNER', amount: raw } } }).then(cashReceivedDone);
        }
      });
    });
  }

  /* ---- THE BACK OFFICE, ON THE MONEY SCREEN (5.0H.72) --------------------

     The owner asked for MONEY to become Bray's home rather than for a fourth
     tab, so this is three short sections on a screen that already exists:
     people to pay, cash that has not reached the business, and what HSF still
     owes a customer in wood.

     WHAT IT DELIBERATELY IS NOT: a dashboard. There are no charts, no ratios
     and no profit line, because HSF does not know every cost it has and a
     confident wrong number is worse than none. Every section answers one
     question and offers one action. */
  function loadBackOffice() {
    api('/operator/back-office').then(function (r) {
      /* api() returns the payload itself and prefixes /api on its own. */
      var d = r || {};
      renderPeopleToPay(d);
      renderBackOfficeRest(d);
    }).catch(function () {
      var b = el('backOfficeBody');
      /* A section that cannot load says so. It does not render zeros, because
         a zero here reads as "nobody is owed anything". */
      if (b) b.innerHTML = '<section class="card"><h2>Back office</h2>' +
        '<p class="empty">This did not load. It is not saying there is nothing here.</p></section>';
    });
  }

  /* A card or a review line named a place on MONEY (go-money data-focus, operator-dead-ends-1). Applied
     when that section has been drawn, once, and only on the MONEY screen. */
  function applyMoneyFocus(which) {
    if (state.moneyFocus !== which || state.screen !== 'money') return;
    state.moneyFocus = null;
    landOn(which === 'cash' ? el('cashCard') : el('payBody'));
  }

  function renderPeopleToPay(d) {
    var box = el('payBody'); if (!box) return;
    api('/operator/back-office?view=people-to-pay').then(function (r) {
      var people = ((r && r.people) || []);
      if (!people.length) {
        box.innerHTML = '<section class="card"><h2>People to pay</h2>' +
          '<p class="empty">Nobody is owed anything that HSF knows about.</p></section>';
        applyMoneyFocus('pay');
        return;
      }
      box.innerHTML = '<section class="card">' +
        '<h2>People to pay</h2>' +
        '<p class="sub">' + people.length + ' ' + (people.length === 1 ? 'person' : 'people') +
          ' · $' + esc(r.total_owed_display) + ' owed</p>' +
        people.map(function (p) {
          return '<div class="rowcard">' +
            '<p class="rowcard-title">' + esc(String(p.driver_name || '').split(/\s+/)[0]) +
              ' · ' + esc(p.work_date) + '</p>' +
            '<p class="sub">' + esc(p.hours_display) + ' hr × $' + esc(p.rate_display) +
              ' = $' + esc(p.base_display) +
              (p.bonus_display ? ' + $' + esc(p.bonus_display) + ' bonus' : '') + '</p>' +
            '<p class="rowcard-strong">OWED $' + esc(p.owed_display) + '</p>' +
            /* WHERE THE HOURS CAME FROM. A number derived from a day the app
               watched and a number somebody remembered deserve different
               confidence, and the person paying should be able to see which
               one this is. */
            '<p class="sub">' + (p.from_the_app
              ? 'From the day the app recorded.'
              : 'Entered by hand. HSF did not watch this day.') + '</p>' +
            '<div class="rowcard-actions">' +
              '<button type="button" class="btn btn--primary" data-act="pay-person" ' +
                'data-id="' + esc(p.compensation_id) + '">MARK PAID</button>' +
            '</div>' +
          '</div>';
        }).join('') +
        '<p class="sub">This is what is owed. Nobody is marked paid until you ' +
          'record a payment.</p>' +
      '</section>';
      applyMoneyFocus('pay');
    }).catch(function () {
      box.innerHTML = '<section class="card"><h2>People to pay</h2>' +
        '<p class="empty">This did not load. It is not saying nobody is owed.</p></section>';
    });
  }

  function renderBackOfficeRest(d) {
    var box = el('backOfficeBody'); if (!box) return;
    var html = '';

    var cash = d.cash_with_driver || [];
    html += '<section class="card" id="cashCard" data-lands="1"><h2>Cash not yet with HSF</h2>';
    if (!cash.length) {
      html += '<p class="empty">No cash is recorded as still being with a driver.</p>';
    } else {
      html += cash.map(function (c) {
        return '<div class="rowcard">' +
          '<p class="rowcard-title">$' + esc(c.amount_display) + ' · ' +
            esc(String(c.driver_name || 'somebody').split(/\s+/)[0]) + '</p>' +
          '<p class="sub">' + esc(c.instrument === 'CHECK' ? 'A check' : 'Cash') +
            ' collected on a delivery. Nobody has recorded it reaching HSF.</p>' +
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-act="cash-received" ' +
              'data-id="' + esc(c.id) + '">I HAVE IT</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }
    html += '</section>';

    var rec = d.service_recovery || [];
    if (rec.length) {
      html += '<section class="card"><h2>Wood HSF still owes</h2>' +
        rec.map(function (r) {
          return '<div class="rowcard">' +
            '<p class="rowcard-title">' + esc(r.what) + '</p>' +
            '<p class="sub">' + esc(r.reason) + '</p>' +
            '<p class="sub">' + (r.pricing_treatment === 'COMPLIMENTARY'
              ? 'Complimentary. No charge, and it is still a delivery to make.'
              : (r.charge_display ? 'Charging $' + esc(r.charge_display) + '.'
                                  : 'Price not decided yet.')) + '</p>' +
            (r.blocked_reason
              ? '<p class="sub"><strong>' + esc(r.blocked_reason) + '</strong> — it cannot ' +
                'go on a Saturday until somebody says what it takes up in a truck.</p>'
              : '') +
          '</div>';
        }).join('') +
      '</section>';
    }

    /* THREE TOTALS, NEVER SUBTRACTED FROM ONE ANOTHER. */
    var t = d.totals || {};
    if (t.revenue) {
      html += '<section class="card"><h2>Totals</h2>' +
        '<p class="rowcard-title">' + esc(t.revenue.label) + ': ' +
          esc(dollars(t.revenue.recognised_cents)) + '</p>' +
        '<p class="sub">' + esc(dollars(t.revenue.received_cents)) + ' reported collected · ' +
          esc(dollars(t.revenue.outstanding_cents)) + ' outstanding</p>' +
        '<p class="rowcard-title">' + esc(t.expenses.label) + ': ' +
          esc(dollars(t.expenses.total_cents)) + '</p>' +
        '<p class="sub">' + esc(t.expenses.basis) + '</p>' +
        '<p class="rowcard-title">' + esc(t.compensation.label) + ': ' +
          esc(dollars(t.compensation.owed_cents)) + ' owed, ' +
          esc(dollars(t.compensation.paid_cents)) + ' paid</p>' +
        '<p class="sub">' + esc(t.compensation.basis) + '</p>' +
        /* SAID OUT LOUD, because the absence of a profit line is a decision and
           a reader is entitled to know it was one. */
        '<p class="sub">' + esc(t.profit_basis) + '</p>' +
      '</section>';
    }
    box.innerHTML = html;
    applyMoneyFocus('cash');
  }

  function dollars(cents) {
    var n = Number(cents) || 0;
    return '$' + (n / 100).toFixed(2);
  }

  /* THE DAY'S MONEY, ON MONEY (5.0H.81D). It used to be a card on the planning
     screen, competing with the route. Money is back office, so it moved here —
     whole: scheduled, assigned, delivered, revenue at risk and why, revenue
     after estimated wages, and what the day can carry — for the day the
     Operator was planning. */
  /* WHICH DAY MONEY IS ABOUT (DP1). Coming from TODAY, it is the day TODAY is closing — the Money
     screen used to open on the next Saturday (the planning date) while Bray was closing Wednesday.
     Coming from a day's own screen, it is that day, as before. The planning date is never moved. */
  var MONEY_STAGES = { ROUTES_COMPLETE: 1, MONEY_BACK: 1, DRIVERS_PAID: 1, DAY_CLOSED: 1 };
  function closingDayFromToday() {
    var c = state.todayData && state.todayData.saturday && state.todayData.saturday.cycle;
    if (!c || c.terminal || !c.date || !MONEY_STAGES[c.stage]) return null;
    return c.date <= HSFBusinessDate.today() ? c.date : null;
  }
  function moneyDate() { return state.moneyDate || state.routeDate; }

  function loadDayEconomics() {
    var body = el('dayMoneyBody');
    if (!body) return;
    /* A SLOW ANSWER FOR YESTERDAY MUST NOT PAINT OVER TODAY (5.0H.19).

       Only the board request had a generation guard. A slow money, plan or
       day-before response could land after the Operator changed Saturday and
       repaint one day's figures beside another day's cards. The date the
       request was made for is captured and checked before anything is drawn. */
    var forDate = moneyDate();
    api('/operator/day-economics?date=' + encodeURIComponent(forDate))
      .then(function (d) {
        if (moneyDate() !== forDate) return;
        stampDate('#dayMoneyCard', forDate);
        var h = el('dayMoneyH');
        if (h) h.textContent = 'Money for ' + satDateWords(forDate);
        body.innerHTML = dayEconomicsHtml(d);
      })
      .catch(function (err) {
        if (moneyDate() !== forDate) return;
        body.innerHTML = '<p class="empty">Could not load this day\u2019s money. ' +
          esc((err && err.message) || '') + '</p>';
      });
  }

  function dayEconomicsHtml(d) {
    var r = d.revenue || {}, e = d.economics || {}, cap = d.capacity || {};
    var risk = d.revenue_at_risk || [];

    var head =
      '<div class="row" style="gap:18px;flex-wrap:wrap">' +
        '<div><div class="sub">Scheduled</div>' +
          '<div style="font-size:26px;font-weight:700">' + esc(r.scheduled_display || '$0.00') + '</div>' +
          '<div class="sub">' + esc(String(r.order_count || 0)) + ' order(s)</div></div>' +
        '<div><div class="sub">Assigned to a driver</div>' +
          '<div style="font-size:26px;font-weight:700">' + esc(r.assigned_display || '$0.00') + '</div></div>' +
        '<div><div class="sub">Delivered</div>' +
          '<div style="font-size:26px;font-weight:700">' + esc(r.delivered_display || '$0.00') + '</div></div>' +
        '<div><div class="sub">AT RISK</div>' +
          '<div style="font-size:26px;font-weight:700"' +
            (r.at_risk_cents ? ' class="bad"' : '') + '>' +
            esc(r.at_risk_display || '$0.00') + '</div></div>' +
      '</div>' +
      '<p class="sub">' + esc(r.basis || '') + '</p>';

    /* EVERY RISK NAMES ITS DOLLARS, ITS CAUSE, AND ITS ONE REPAIR. */
    var riskHtml = risk.length
      ? '<h3>Revenue at risk</h3>' +
        risk.map(function (x) {
          return '<div class="reread">' +
            '<strong>' + esc(x.amount_due_display || '') + ' — ' + esc(x.customer_name || '') +
              '</strong> <span class="pill pill--bad">' + esc(x.risk) + '</span>' +
            (x.time_commitment ? ' <span class="pill">' + esc(x.time_commitment) + '</span>' : '') +
            '<br><span class="sub">' + esc(x.cause) + '</span>' +
            '<br><strong>Fix:</strong> ' + esc(x.repair) +
          '</div>';
        }).join('')
      : '<div class="note-inline">Nothing at risk on this day — every order has ' +
          'a driver, and every one of those drivers has a measured truck and has ' +
          'said yes.</div>';

    /* WAGES. The label is attached to the number, not to a caption. */
    var econ =
      '<h3>' + esc(e.after_wages_label || 'Revenue after estimated Driver wages') + '</h3>' +
      (e.after_wages_display
        ? '<p style="font-size:22px;font-weight:700;margin:4px 0">' +
            esc(e.after_wages_display) + '</p>' +
          '<p class="sub">' + esc(r.scheduled_display || '') + ' scheduled less ' +
            esc(e.measured_wages_display || '') + ' in driver wages at ' +
            esc(e.labor_rate_display || '$16.00/hour') + '. ' + esc(e.wages_basis || '') + '</p>'
        : '<p class="sub">' + esc(e.wages_basis || '') + '</p>') +
      '<div class="reread"><strong>This is not profit.</strong> ' + esc(e.not_profit || '') + '</div>';

    /* PER DRIVER, with the reload comparison where the decision actually is. */
    var perDriver = (d.drivers || []).length
      ? '<h3>By driver</h3>' + (d.drivers || []).map(function (x) {
          return '<div class="rowcard">' +
            '<div class="rowcard-main"><strong>' + esc(x.driver_name) + '</strong> ' +
              '<span class="pill">' + esc(x.route_status) + '</span> ' +
              (x.reloads
                ? '<span class="pill pill--warn">' + x.reloads + ' RELOAD' +
                  (x.reloads > 1 ? 'S' : '') + '</span>'
                : '<span class="pill pill--ok">ONE LOAD</span>') +
              '<div class="sub">' + esc(x.revenue_display || '') + ' on ' + x.stops +
                ' stop(s), ' + x.delivered + ' delivered</div>' +
              '<div class="sub">' + esc(x.reload_note || '') + '</div>' +
              '<div class="sub">' +
                (x.after_wages_display
                  ? esc(x.after_wages_label) + ': ' + esc(x.after_wages_display) +
                    ' (' + esc(x.measured_wage_display || '') + ' wages, ' +
                    esc(String(x.measured_minutes)) + ' min measured)'
                  : esc(x.wage_basis || '')) +
              '</div>' +
            '</div>' +
          '</div>';
        }).join('')
      : '';

    /* SATURDAY CAPACITY: one sentence, then the people it is about. */
    var capHtml =
      '<h3>What this day can carry</h3>' +
      '<div class="' + (cap.drivers_with_unknown_capacity ? 'reread' : 'note-inline') + '">' +
        esc(cap.headline || '') +
      '</div>' +
      (cap.not_asked_note ? '<p class="sub">' + esc(cap.not_asked_note) + '</p>' : '') +
      ((cap.drivers || []).length
        ? '<dl>' + (cap.drivers || []).map(function (c) {
            return '<dt>' + esc(c.driver_name) + '</dt><dd>' + esc(c.note) + '</dd>';
          }).join('') + '</dl>'
        : '<p class="sub">Nobody has said yes to this day yet.</p>');

    return head + riskHtml + econ + perDriver + capHtml;
  }


  /* HOW CUSTOMERS PAID, FOR ONE DAY (owner-review-train-3, owner 2026-10-08: "the most important information"). One list: the customer,
     how they paid, how much, and whether HSF has SEEN the money. A Venmo, Zelle or check that the driver only REPORTED is "to confirm"
     with a one-tap CONFIRM for the reported amount (the driver records just the method; the owner looks in the account and confirms).
     Cash a driver is still carrying says so. Read from the money answer for the day; nothing here is a second ledger. */
  var PAID_METHOD = { CASH: 'Cash', CHECK: 'Check', VENMO: 'Venmo', ZELLE: 'Zelle', WRITTEN_OFF: 'Written off', UNPAID: 'Not paid' };
  function paidRowsOf(m) {
    var rows = [];
    (m.needs_action_now || []).forEach(function (e) {
      var claimed = /NOT VERIFIED|NOT YET SEEN/.test(String(e.reason || ''));
      var unpaid = e.reason === 'UNPAID';
      rows.push({ e: e, state: claimed ? 'CONFIRM' : (unpaid ? 'UNPAID' : 'CHECK'), order: claimed ? 0 : (unpaid ? 2 : 1) });
    });
    (m.returning_with_driver || []).forEach(function (e) { rows.push({ e: e, state: 'WITH_DRIVER', order: 3 }); });
    (m.reconciled || []).forEach(function (e) { rows.push({ e: e, state: /WRITTEN OFF/.test(String(e.reason || '')) ? 'WRITTEN_OFF' : 'PAID', order: 4 }); });
    return rows.sort(function (a, b) { return a.order - b.order; });
  }
  function paidRowHtml(r) {
    var e = r.e, method = String(e.method || '').toUpperCase();
    var cents = (e.verified_amount_cents !== null && e.verified_amount_cents !== undefined && r.state !== 'UNPAID') ? e.verified_amount_cents : e.due_cents;
    var label = { CONFIRM: ['to confirm', 'ans-maybe'], UNPAID: ['not paid', 'ans-no'], CHECK: ['check the amount', 'ans-maybe'],
      WITH_DRIVER: ['driver has it', 'ans-maybe'], WRITTEN_OFF: ['written off', 'ans-maybe'], PAID: ['paid', 'ans-yes'] }[r.state];
    return '<li class="paidrow paidrow--' + r.state.toLowerCase() + '" data-stop="' + esc(e.route_stop_id) + '">' +
      '<div class="paidrow-top"><strong class="paidrow-name">' + esc(e.customer_name || 'Customer') + '</strong>' +
        '<span class="ans-label ' + label[1] + '">' + esc(label[0]) + '</span></div>' +
      '<p class="paidrow-meta">' + esc(PAID_METHOD[method] || (method ? method.charAt(0) + method.slice(1).toLowerCase() : 'Method not recorded')) +
        ' · ' + esc(dmMoney(cents)) + (e.driver_name ? ' · ' + esc(String(e.driver_name).split(/\s+/)[0]) : '') + '</p>' +
      (r.state === 'CONFIRM'
        ? '<div class="rowcard-actions"><button type="button" class="btn btn--ok btn--sm" data-act="paid-confirm" data-stop="' + esc(e.route_stop_id) +
            '" data-cents="' + esc(String(cents)) + '">CONFIRM ' + esc(dmMoney(cents)) + '</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="paid-other" data-stop="' + esc(e.route_stop_id) + '" data-due="' + esc(String(e.due_cents)) + '">DIFFERENT AMOUNT</button></div>'
        : '') +
    '</li>';
  }
  function renderPaid() {
    var date = moneyDate();
    el('main').innerHTML =
      '<section class="card paid-head"><h2>How customers paid</h2><p class="sub">' + esc(satDateWords(date)) + '</p>' +
        '<div id="paidCounts"></div></section>' +
      '<section class="card"><ul class="paidlist" id="paidList"><li class="empty">Loading…</li></ul></section>';
    return api('/operator/money?date=' + encodeURIComponent(date)).then(function (m) {
      if (state.screen !== 'paid' || !el('paidList')) return;
      var rows = paidRowsOf(m || {});
      var n = function (st) { return rows.filter(function (r) { return r.state === st; }).length; };
      el('paidCounts').innerHTML = rows.length
        ? '<p class="ms-line">' + n('PAID') + ' paid' + (n('CONFIRM') ? ' · <strong>' + n('CONFIRM') + ' to confirm</strong>' : '') +
            (n('WITH_DRIVER') ? ' · ' + n('WITH_DRIVER') + ' with a driver' : '') + (n('UNPAID') ? ' · ' + n('UNPAID') + ' not paid' : '') + '</p>'
        : '';
      el('paidList').innerHTML = rows.length ? rows.map(paidRowHtml).join('') : '<li class="empty">No finished deliveries on this day yet.</li>';
    }).catch(function () {
      if (el('paidList')) el('paidList').innerHTML = '<li class="empty">That did not load.</li>';
    });
  }

  function renderMoney() {
    el('main').innerHTML =
      /* ONE CLEAR SUMMARY, THEN THE DETAILS BEHIND A TAP (owner-review-train-3, owner 2026-10-08: "the money screen for Thursday
         is completely off, too much going on"): the day, what was collected, what is still owed, the cash to bank, and the one
         thing to do. Everything that was on this screen is still here, in Details. */
      '<section class="card" id="moneySummary"><p class="empty">Loading…</p></section>' +
      /* NEEDS ATTENTION (5.0H.82). Bray's money work, as one line of counts and
         one REVIEW. Everything HSF could settle from evidence is already settled. */
      '<div id="truthBody"></div>' +
      '<details class="money-details" id="moneyDetails"><summary>Details: drivers, pay, expenses and the season</summary>' +
      '<div id="moneyHead"><section class="card"><p class="empty">Loading…</p></section></div>' +
      /* THE DAY'S MONEY, IN THE ORDER THE OWNER ASKS IT (MB1): is it all accounted for, what is
         still out, what is in the house, what does HSF owe each driver, what is unknown. */
      '<section class="card" id="dmCard"><h2 id="dmH">Money for ' +
        esc(satDateWords(moneyDate())) + '</h2>' +
        '<div id="dmBody"><p class="empty">Loading\u2026</p></div></section>' +
      '<div id="revBody"></div>' +
      '<section class="card" id="dayMoneyCard"><h2 id="dayMoneyH">Money for ' +
        esc(satDateWords(moneyDate())) + '</h2>' +
        '<div id="dayMoneyBody"><p class="empty">Loading\u2026</p></div></section>' +
      '<h2 class="h">Per driver</h2>' +
      '<div id="driverMoneyBody"><p class="empty">Loading…</p></div>' +
      '<div id="moneyBody"><p class="empty">Loading…</p></div>' +
      /* PEOPLE TO PAY (5.0H.72). Not a payroll report — a list of people and
         one button each. Bray should never have to open a report before he can
         pay somebody. */
      '<div id="payBody" data-lands="1"></div>' +
      /* SPENDING LIVES WITH THE MONEY, and is deliberately small. Two fields,
         no categories, no accounting. It is a note that money left, not a
         ledger. */
      '<section class="card">' +
        '<h2>Recorded expenses</h2>' +
        '<div id="expenseHead"><p class="sub">Loading…</p></div>' +
        '<button type="button" class="btn btn--primary" data-act="add-expense">+ ADD EXPENSE</button>' +
        '<p class="sub">What HSF has spent that somebody wrote down. This is not a ' +
          'complete cost of doing business, and it is not profit.</p>' +
      '</section>' +
      '<div id="backOfficeBody"></div>' +
      '<div id="feeEconBody"></div>' +
      '</details>';
    /* Neither answer has arrived yet, so neither may be claimed. */
    state.moneyTotals = null; state.moneyOpen = null; state.moneyOwedDisplay = null;
    state.moneyStates = null;
    loadRevenue();
    loadDayMoney(moneyDate());
    loadDayEconomics();
    loadMoney(moneyDate());
    loadExpenses();
    loadBackOffice();
    loadMoneyTruth();
    loadFeeEconomics();
  }

  /* ---------- LONG-DISTANCE ECONOMICS (delivery-fee-economics-1) ----------
     What the quotes taught. Small, behind one heading, and advice only: a cohort under the evidence
     limit says LOW EVIDENCE, and above it the best observed fee is a RECOMMENDATION. Nothing here
     changes the policy. Contribution is an estimate and says so. */
  function loadFeeEconomics() {
    var box = el('feeEconBody');
    if (!box) return;
    var q = state.feeEconWindow === 'SEASON' ? '?season=' + new Date().getFullYear() : '?days=90';
    return api('/operator/delivery-fee' + q).then(function (d) {
      var b = el('feeEconBody'); if (!b) return;
      var t = d.totals || {};
      var dol = function (c) { return c === null || c === undefined ? '\u2014' : feeWordsClient(c); };
      var pct = function (p) { return p === null || p === undefined ? 'no decisions yet' : p + '%'; };
      b.innerHTML = '<section class="card" id="feeEconCard"><details class="daydetail" id="feeEconDetails"' + (state.feeEconWindow ? ' open' : '') + '>' +
        '<summary><strong>LONG-DISTANCE ECONOMICS</strong> \u00b7 ' + esc(d.window) + '</summary>' +
        '<div class="feetools" style="margin:8px 0">' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="fee-econ-window" data-id="DAYS">Last 90 days</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="fee-econ-window" data-id="SEASON">This season</button>' +
        '</div>' +
        '<ul class="list small" data-fee-econ-totals>' +
          '<li>Quotes sent: ' + t.quotes + ' (' + t.open + ' still waiting)</li>' +
          (t.delivered_before_answer ? '<li>Delivered before an answer: ' + t.delivered_before_answer + ' (no fee charged, never counted as a decline)</li>' : '') +
          '<li>Accepted: ' + t.accepted + ' \u00b7 acceptance ' + esc(pct(t.acceptance_pct)) + ' of ' + t.decided + ' decided</li>' +
          '<li>Fees agreed: ' + dol(t.fees_agreed_cents) + ' (collected when paid, in MONEY)</li>' +
          '<li>Said no to the fee: ' + t.declined_fee + ' (fee lost)</li>' +
          '<li>Said no to the total: ' + t.declined_total + '</li>' +
          '<li>No response: ' + t.no_response + ' (never counted as fee lost)</li>' +
          '<li>Average fee: ' + dol(t.avg_fee_cents) + ' \u00b7 average ' + (t.avg_minutes === null ? '\u2014' : t.avg_minutes) + ' min one way</li>' +
          '<li>Estimated contribution: ' + dol(t.estimated_contribution_cents) + ' (an estimate)</li>' +
        '</ul>' +
        (d.cohorts || []).map(function (c) {
          return '<div class="rowcard" data-fee-cohort="' + esc(c.key) + '"><p class="rowcard-meta"><strong>' + esc(c.label) + '</strong> \u00b7 ' +
            c.quotes + ' quotes \u00b7 ' + c.decided + ' decided</p>' +
            (c.low_evidence
              ? '<p class="rowcard-meta"><span class="pill pill--warn">LOW EVIDENCE</span> ' + c.decided + ' of ' + c.evidence_needed + ' decided. No advice yet.</p>'
              : '<p class="rowcard-meta">Acceptance ' + esc(pct(c.acceptance_pct)) + '</p>' +
                (c.levels || []).map(function (l) {
                  return '<p class="rowcard-meta">' + dol(l.fee_cents) + ': ' + l.accepted + ' of ' + l.decided + ' said yes' +
                    (l.expected_contribution_cents === null ? '' : ' \u00b7 expected ' + dol(l.expected_contribution_cents) + ' per quote') + '</p>';
                }).join('') +
                (c.recommendation
                  ? '<p class="rowcard-meta"><strong>RECOMMENDATION: ' + dol(c.recommendation.fee_cents) + '</strong> (advice only; the policy is unchanged)</p>'
                  : '<p class="rowcard-meta">' + esc(c.recommendation_note || '') + '</p>')) +
            '</div>';
        }).join('') +
        '<p class="sub">' + esc(d.capacity_note) + ' ' + esc(d.estimate_note) + '</p>' +
        '</details></section>';
    }).catch(function () { var b = el('feeEconBody'); if (b) b.innerHTML = ''; });
  }

  /* ---------- MONEY TRUTH: WHAT STILL NEEDS BRAY (5.0H.82) ----------

     Not an accounting screen. One line of counts, one REVIEW, and inside it one
     action per item. The sheet is the app's ordinary sheet, which is one scroll
     container, so nothing here scrolls inside something else that scrolls. */
  function loadMoneyTruth() {
    var box = el('truthBody');
    if (!box) return;
    return api('/operator/money-truth').then(function (d) {
      state.moneyTruth = d || null;
      paintMoneyTruth();
    }).catch(function () {
      var b = el('truthBody');
      if (b) b.innerHTML = '<section class="card"><h2>Needs attention</h2>' +
        '<p class="empty">This did not load. It is not saying nothing needs you.</p></section>';
    });
  }

  function truthCounts(d) {
    var c = (d && d.counts) || {};
    var parts = [];
    var add = function (n, one, many) { if (n) parts.push(n + ' ' + (n === 1 ? one : many)); };
    add(Number(c.payments_to_verify || 0), 'payment to verify', 'payments to verify');
    add(Number(c.historical_deliveries_to_confirm || 0), 'past delivery to confirm', 'past deliveries to confirm');
    add(Number(c.data_questions || 0), 'question about money', 'questions about money');
    /* money-books-fixes-1: cash counted in that never reached the deposit list, and a day that ended
       at the customer with no return. Both are the owner's to answer; HSF never fills them in. */
    add(Number(c.cash_not_banked || 0), 'delivery of cash counted, not banked', 'deliveries of cash counted, not banked');
    add(Number(c.labor_time_needs_evidence || 0), 'day of labor time needs evidence', 'days of labor time need evidence');
    return parts;
  }

  function paintMoneyTruth() {
    var box = el('truthBody');
    var d = state.moneyTruth;
    if (!box || !d) return;
    var parts = truthCounts(d);
    box.innerHTML = '<section class="card" id="truthCard"><h2>Needs attention</h2>' +
      (parts.length
        ? '<ul class="tight">' + parts.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' +
          '<button type="button" class="btn btn--primary" data-act="truth-review">REVIEW</button>'
        : '<p class="sub">Nothing. Every completed delivery is charged once, and nothing is waiting on you.</p>') +
      '</section>';
    syncMoneyPrimary();
  }

  function truthDollars(c) { return '$' + (Number(c || 0) / 100).toFixed(2); }

  function openMoneyTruthSheet() {
    var d = state.moneyTruth || {};
    var pays = d.payments || [];
    var hist = d.historical || [];
    var qs = d.data_questions || [];
    var cashRows = d.cash_not_banked || [];
    var laborRows = d.labor_evidence || [];
    var c = d.counts || {};
    var words = { AWAITING_CONFIRMATION: 'driver reported it, not checked', PAYMENT_UNKNOWN: 'nobody said',
      UNPAID: 'not paid', PARTIAL: 'part paid' };
    var body =
      (pays.length
        ? '<h3 class="h">Payments to verify</h3>' + pays.map(function (p) {
            var oid = esc(p.order_id);
            /* STARTS FROM WHAT THE DRIVER REPORTED (DP1): the amount and the method he said, so a
               payment that arrived as reported is one SAVE. A different amount is typed over it. */
            var rm = String(p.reported_method || p.payment_method || '').toUpperCase();
            var rc = p.reported_cents === null || p.reported_cents === undefined ? null : Number(p.reported_cents);
            var src = { CHECK: 'CHECK_DEPOSITED', VENMO: 'VENMO_ACCOUNT', ZELLE: 'ZELLE_ACCOUNT' }[rm] || 'CASH_COUNTED';
            var opt = function (v, label, pick) { return '<option value="' + v + '"' + (v === pick ? ' selected' : '') + '>' + label + '</option>'; };
            return '<div class="rowcard" data-truth-pay="' + oid + '">' +
              '<p class="rowcard-title">' + esc(p.customer_name || 'Customer') + ' · ' + esc(p.occurred_date) + '</p>' +
              '<p class="sub">Charged ' + esc(truthDollars(p.amount_cents)) + ' · received ' +
                esc(truthDollars(p.received_cents)) + ' · ' + esc(words[p.status] || p.status) + '</p>' +
              '<label class="field"><span>Amount actually received ($)' +
                (rc !== null && rc > 0 ? ' · the driver said ' + esc(truthDollars(rc)) : '') + '</span>' +
                '<input type="text" inputmode="decimal" class="tv-paid" autocomplete="off" value="' +
                  (rc !== null && rc > 0 ? esc((rc / 100).toFixed(2)) : '') + '"></label>' +
              '<label class="field"><span>How it was paid</span><select class="tv-method">' +
                opt('CASH', 'Cash', rm) + opt('CHECK', 'Check', rm) + opt('VENMO', 'Venmo', rm) + opt('ZELLE', 'Zelle', rm) +
                '</select></label>' +
              '<label class="field"><span>How you checked</span><select class="tv-source">' +
                opt('CASH_COUNTED', 'Counted the cash', src) + opt('CHECK_DEPOSITED', 'Check deposited', src) +
                opt('VENMO_ACCOUNT', 'Seen in Venmo', src) + opt('ZELLE_ACCOUNT', 'Seen in the bank', src) +
                '</select></label>' +
              '<button type="button" class="btn btn--primary" data-act="truth-verify" data-id="' + oid + '">SAVE</button>' +
              '<p class="sub tv-says" aria-live="polite"></p>' +
            '</div>';
          }).join('')
        : '') +
      (hist.length
        ? '<h3 class="h">Past deliveries to confirm</h3>' + hist.map(function (h) {
            return '<div class="rowcard"><p class="rowcard-title">' + esc(h.date) + ' · ' + h.count +
              (h.count === 1 ? ' delivery' : ' deliveries') + '</p>' +
              '<p class="sub">HSF has no record they happened. Confirm them in MORE → Record a manual day. ' +
                'Nothing is filled in for you.</p></div>';
          }).join('')
        : '') +
      (qs.length
        ? '<h3 class="h">Questions about money</h3>' + qs.map(function (q) {
            if (q.type === 'UNLINKED_MONEY_MAY_COVER_ORDERS') {
              return '<div class="rowcard"><p class="rowcard-title">Does ' + esc(truthDollars(q.amount_cents)) +
                ' recorded on ' + esc(q.entry_date) + ' cover ' + q.order_ids.length +
                (q.order_ids.length === 1 ? ' delivery' : ' deliveries') + ' from ' + esc(q.business_date) + '?</p>' +
                '<p class="sub">It is exactly what they were charged. Saying yes stops that money being counted twice.</p>' +
                '<button type="button" class="btn btn--primary" data-act="truth-link" data-id="' + esc(q.entry_id) + '" ' +
                  'data-orders="' + esc(q.order_ids.join(',')) + '">YES, IT COVERS THEM</button>' +
                '<p class="sub tv-says" aria-live="polite"></p></div>';
            }
            return '<div class="rowcard"><p class="rowcard-title">One order has ' + esc(String(q.entries)) +
              ' money lines</p><p class="sub">HSF charges each real order once. Say which line is right on the ' +
              'revenue list below.</p></div>';
          }).join('')
        : '') +
      /* CASH COUNTED, NOT BANKED (money-books-fixes-1, B1). Counted in here, never on the deposit list.
         HSF does not know where the notes are now, so it asks: one choice, an optional bank day, SAVE. */
      (cashRows.length
        ? '<h3 class="h">Cash counted, not banked</h3>' + cashRows.map(function (x) {
            var sid = esc(x.route_stop_id);
            return '<div class="rowcard" data-truth-cash="' + sid + '">' +
              '<p class="rowcard-title">' + esc(x.customer_name || 'Customer') + ' · ' + esc(x.delivery_date) + '</p>' +
              '<p class="sub">' + esc(x.known) + ' ' + esc(x.why) + '</p>' +
              '<label class="field"><span>Where is it now?</span><select class="tc-where">' +
                '<option value="HOUSE">Still in the house</option>' +
                '<option value="BANKED">Banked</option></select></label>' +
              '<label class="field"><span>Day it was banked (only if banked)</span>' +
                '<input type="date" class="tc-date" autocomplete="off"></label>' +
              '<button type="button" class="btn btn--primary" data-act="truth-cash" data-id="' + sid + '">SAVE</button>' +
              '<p class="sub tv-says" aria-live="polite"></p>' +
            '</div>';
          }).join('')
        : '') +
      /* LABOR TIME NEEDS EVIDENCE (money-books-fixes-1). Known, missing, what it costs; the owner says
         how the day ended. No time is ever filled in for him. */
      (laborRows.length
        ? '<h3 class="h">Labor time needs evidence</h3>' + laborRows.map(function (x) {
            var rid = esc(x.route_id);
            return '<div class="rowcard" data-truth-labor="' + rid + '">' +
              '<p class="rowcard-title">' + esc(x.title) + '</p>' +
              '<p class="sub"><strong>Known:</strong> ' + esc(x.known) + '</p>' +
              '<p class="sub"><strong>Missing:</strong> ' + esc(x.missing) + '</p>' +
              '<p class="sub"><strong>What it costs:</strong> ' + esc(x.consequence) + '</p>' +
              '<label class="field"><span>How did the day end?</span><select class="tl-answer">' +
                '<option value="">Choose…</option>' +
                '<option value="RETURNED">He drove back to the barn</option>' +
                '<option value="NO_RETURN">He went home from the last customer</option></select></label>' +
              '<label class="field"><span>Time he got back (only if he drove back)</span>' +
                '<input type="time" class="tl-time" autocomplete="off"></label>' +
              '<button type="button" class="btn btn--primary" data-act="truth-labor" data-id="' + rid + '">SAVE</button>' +
              '<p class="sub tv-says" aria-live="polite"></p>' +
            '</div>';
          }).join('')
        : '');
    openSheet({ title: 'Needs attention', subtitle: 'Delivered is not paid. Charged is not received.',
      body: body || '<p class="sub">Nothing needs you.</p>', okLabel: null, cancelLabel: 'Done',
      staticActions: true });
  }

  /* THE HEADLINE MUST AGREE WITH THE LIST UNDER IT (5.0H.52, Part 31).
   *
   * A screenshot caught this saying "ALL THE MONEY IS IN — $0.00 outstanding —
   * every delivery that has been made has been paid for", directly above
   * "NEEDS ACTION: Tomas Reyn $295.00 UNPAID". Both numbers were true and they
   * were true of different things: the headline came from the revenue endpoint,
   * which is scoped to a YEAR, and the list from the money endpoint, which is
   * not. On the money screen, of all screens, that is not a rounding
   * difference — it is the app telling the owner not to chase money it is
   * simultaneously telling him is owed.
   *
   * So the headline is now the answer to the question the list answers: is
   * there anything on this screen that needs a decision? */
  function moneyHeadHtml(t, needsAction) {
    var out = Number((t && t.outstanding_cents) || 0);
    var open = needsAction === null || needsAction === undefined ? null : Number(needsAction);
    /* THE HEADLINE AGREES WITH EVERY LIST ON THE SCREEN, NOT JUST ONE (5.0H.81D).
       "All the money is in — every delivery that has been made has been paid for"
       was drawn above a Needs action list holding a cash delivery still waiting to
       be confirmed, because the year's total and the last month's list were both
       empty while that list is neither. It may only be said when nothing anywhere
       on this screen still needs sorting out. */
    var older = Number(state.moneyRevenueOpen || 0);
    if (!out && open === 0 && older > 0) {
      return '<section class="card card--stage">' +
        /* "Not settled yet" answers the question the headline exists for: somebody
           still owes HSF money, or a payment is waiting to be confirmed. */
        '<h2>Not settled yet</h2>' +
        '<p class="stage-when">Nothing new to collect this month. ' + older + ' older deliver' +
          (older === 1 ? 'y has' : 'ies have') + ' not been settled: still owed, or waiting to be ' +
          'confirmed. They are listed below under Needs action.</p>' +
      '</section>';
    }
    if (!out && open === 0) {
      return '<section class="card card--clear">' +
        '<h2>All the money is in.</h2>' +
        '<p class="stage-when">$0.00 outstanding</p>' +
        '<p class="sub">Every delivery that has been made has been paid for.</p>' +
      '</section>';
    }
    /* MONEY OWED IS MONEY OWED (5.0H.56, Part 31).
     *
     * This said "N deliveries still to settle" and then "Nothing is outstanding
     * for 2026" directly above two unpaid deliveries worth $404. Both halves
     * were true of different things — the revenue card counts one calendar
     * year, the list does not — and together they read as the app telling Harlan
     * he is owed nothing while showing him what he is owed.
     *
     * So the amount leads, because that is the fact he acts on, and the year
     * scoping is stated as the footnote it actually is. */
    if (!out && open) {
      /* TWO NUMBERS, BECAUSE THEY ARE TWO JOBS
         (5.0H.56 continuation, Item 8).

         Part 31 fixed the contradiction — "Nothing is outstanding" above $404
         of unpaid deliveries — by leading with the amount. That was right and
         it was not enough: one combined figure still mixes money a customer
         will hand over next week with money from months ago that nobody is
         going to collect in cash.

         Harlan does two different things with those. The recent one he chases.
         The old one he sits down and settles: rings them, writes it off, or
         finds the payment that was never recorded. So the card names both,
         and the recent number is the headline because it is the one that
         changes this week. */
      var now = state.moneyOwedNowDisplay;
      var old = state.moneyToSortOutDisplay;
      var oldN = state.moneyToSortOutCount || 0;
      var hasNow = now && now !== '0.00';
      var hasOld = oldN > 0 && old && old !== '0.00';

      return '<section class="card card--stage">' +
        '<h2>' + (hasNow ? '$' + esc(now) + ' to collect' :
                  hasOld ? 'Nothing new to collect' :
                  open + ' deliver' + (open === 1 ? 'y' : 'ies') + ' still to settle') + '</h2>' +
        (hasNow
          ? '<p class="stage-when">From the last month of Saturdays. ' +
              'Listed below, worst first.</p>'
          : '<p class="stage-when">Every recent delivery has been paid for.</p>') +
        (hasOld
          ? '<p class="sub"><strong>Separately: $' + esc(old) + ' across ' + oldN +
              ' older deliver' + (oldN === 1 ? 'y' : 'ies') + '.</strong> ' +
              'Those are old enough that they are probably a record that never ' +
              'got closed rather than somebody who still owes you. They need ' +
              'sorting out, not chasing.</p>'
          : '') +
        '<p class="sub">The ' + esc(String((t && t.year) || 'this year')) +
          ' totals further down count that calendar year only. That is why they ' +
          'can read $0.00 while this is outstanding.</p>' +
      '</section>';
    }
    /* THE SCREENSHOT THAT CAUSED THIS (5.0H.73).

       The owner sent his own MONEY screen. It read:

           STILL OUT
           $885.00
           Everything below needs a decision from you.

       Both lines were wrong. The $885 was $590 a customer had already paid by
       Venmo that nobody had checked the account for, plus $295 of cash in a
       driver's pocket. Not one dollar of it was a customer who owed HSF money,
       and "still out" says the business is owed money it is not owed.

       And "needs a decision from you" was addressed to Lyle, about work that is
       Bray's — verification and custody are back office. Being told every
       morning that something needs your decision, when it does not and is not
       yours, is how a person learns to stop reading a screen.

       So the states are named apart, and the sentence underneath depends on who
       is looking. Lyle is not locked out of any of it — he is simply not told
       it is his to decide. */
    var ms = state.moneyStates || null;
    if (ms) {
      var owes = Number(ms.customer_owes_cents) || 0;
      var mine = state.identity === 'BRAY' || state.identity === 'ADMIN';
      var parts = [];
      if (Number(ms.awaiting_verification_cents) > 0) {
        parts.push('$' + esc(ms.awaiting_verification_display) + ' paid but not yet checked');
      }
      if (Number(ms.with_driver_cents) > 0) {
        parts.push('$' + esc(ms.with_driver_display) + ' of cash still with a driver');
      }
      return '<section class="card card--stage">' +
        (owes > 0
          ? '<h2>$' + esc(ms.customer_owes_display) + ' a customer has not paid</h2>' +
            '<p class="sub">' + esc(ms.customer_owes_count) +
              (ms.customer_owes_count === 1 ? ' delivery' : ' deliveries') +
              ' with nothing recorded against them.</p>'
          : '<h2>No customer owes HSF money</h2>') +
        (parts.length
          ? '<p class="sub"><strong>Back office:</strong> ' + parts.join(' · ') + '.</p>' +
            '<p class="sub">' + (mine
              ? 'Checking those is your job. They are listed below.'
              : 'Bray is handling those. Nothing here needs a decision from you.') +
            '</p>'
          : '<p class="sub">Nothing is waiting to be checked or handed over.</p>') +
      '</section>';
    }

    /* Before the breakdown has arrived, say only what is certain. */
    return '<section class="card card--stage">' +
      '<h2>Not settled yet</h2>' +
      '<p class="money-big">$' + esc(t.outstanding_display) + '</p>' +
      '<p class="sub">Reading what that is made of…</p>' +
    '</section>';
  }

  /* Both halves arrive independently, so the head is drawn from whichever facts
     are in hand and redrawn when the other lands. Until the list has answered,
     `needs_open` is null and the headline never claims everything is settled. */
  function paintMoneyHead() {
    var head = el('moneyHead');
    if (head && state.moneyTotals) {
      head.innerHTML = moneyHeadHtml(state.moneyTotals, state.moneyOpen);
    }
  }

  function loadExpenses() {
    return api('/operator/expenses').then(function (d) {
      var box = el('expenseHead');
      if (!box) return;
      var rows = (d.expenses || []).filter(function (r) { return r.status !== 'VOID'; });
      box.innerHTML = rows.length
        ? '<p class="money-mid">$' + esc(d.total_display) + ' spent</p>' +
          '<p class="sub">' + rows.length + ' recorded.</p>'
        : '<p class="sub">Nothing recorded yet.</p>';
    }).catch(function () {
      var box = el('expenseHead');
      if (box) box.innerHTML = '<p class="sub">Could not load what has been spent.</p>';
    });
  }

  function loadRevenue() {
    return api('/operator/revenue').then(function (d) {
      var t = d.totals;
      var box = el('revBody');
      if (!box) return;

      state.moneyTotals = t;
      /* EVERY DELIVERY STILL NEEDING ACTION, ANY YEAR (5.0H.81D rerun finding). The
         totals are one calendar year; the Needs action list below them is not. */
      state.moneyRevenueOpen = Number(d.needs_action_total || 0);
      paintMoneyHead();

      box.innerHTML =
        /* THE YEAR IN FOUR PLAIN NUMBERS (Revenue Truth 2). "Captured" was what deliveries were
           worth and was read as money collected. Collected is money that arrived; money paid over
           the price waits under NEEDS A DECISION; tips are the drivers' and never count. */
        '<section class="card">' +
          '<h2>' + esc(d.year) + ' revenue</h2>' +
          '<div class="figures">' +
            '<div class="figure figure--lead"><dt>Collected</dt><dd>$' +
              esc(t.collected_display || t.received_display) + '</dd></div>' +
            '<div class="figure ' + (t.outstanding_cents ? 'figure--warn' : '') + '">' +
              '<dt>Still owed</dt><dd>$' + esc(t.outstanding_display) + '</dd></div>' +
            (t.tips_cents
              ? '<div class="figure"><dt>Tips (the drivers\u2019, not revenue)</dt><dd>$' +
                esc(t.tips_display) + '</dd></div>' : '') +
            (t.needs_review_count
              ? '<div class="figure figure--bad"><dt>Needs a decision</dt>' +
                '<dd>$' + esc(t.needs_review_display) + ' paid over the price</dd></div>'
              : '') +
            (t.make_goods
              ? '<div class="figure"><dt>Free make-goods</dt><dd>' + t.make_goods + '</dd></div>' : '') +
          '</div>' +
          '<p class="sub">Collected is the money HSF actually received for deliveries and sales. ' +
            'Money paid over the price is not counted until someone says what it was. ' +
            'Tips are the drivers\u2019 and never count.</p>' +
          '<button type="button" class="btn btn--sm" data-act="past-sale">RECORD PAST SALE</button>' +
        '</section>' +

        ((d.completed_unrecorded || []).length
          ? '<section class="card"><h2>Completed, but no money recorded</h2>' +
            '<p class="sub">These are marked completed, but nothing says what was delivered or paid, ' +
              'so they are not in the numbers above.</p>' +
            d.completed_unrecorded.map(function (c) {
              return '<div class="rowcard"><div class="rowcard-top"><strong>' +
                  esc(c.customer_name || 'Order') + '</strong>' +
                  '<span>' + esc(c.delivery_date || '') + '</span></div>' +
                '<p class="rowcard-meta">' + esc(c.package || '') +
                  (c.due_display ? ' \u00b7 $' + esc(c.due_display) : '') + '</p>' +
                '<button type="button" class="btn btn--sm" data-act="past-delivery" data-id="' +
                  esc(c.order_id) + '">RECORD THE DELIVERY</button></div>';
            }).join('') + '</section>'
          : '') +

        (d.needs_action.length
          ? '<section class="card"><h2>Needs action</h2>' +
            d.needs_action.map(revenueCard).join('') + '</section>'
          : '') +

        '<section class="card"><h2>Recent revenue</h2>' +
          (d.recent.length
            ? d.recent.map(revenueCard).join('')
            : '<p class="empty">Nothing recorded yet.</p>') +
        '</section>' +

        '<details class="det"><summary>By year, and older records</summary>' +
          '<div style="margin-top:10px">' +
            (d.years || []).map(function (y) {
              return '<div class="rowcard"><div class="rowcard-top"><strong>' + esc(y.year) + '</strong>' +
                '<span>$' + esc(y.captured_display) + '</span></div>' +
                '<p class="rowcard-meta">' + y.entries + ' entr(ies) · $' + esc(y.received_display) + ' received</p></div>';
            }).join('') +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="legacy-import">IMPORT LEGACY REVENUE</button>' +
          '</div>' +
        '</details>';
    }).catch(function (err) {
      var box = el('revBody');
      if (box) box.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
    });
  }

  /* A REVENUE ROW'S STATE, IN WORDS (5.0H.56 continuation).

     The fallback branch below rendered `r.status` straight onto the pill, so a
     row could show Harlan AWAITING_CONFIRMATION or ALREADY_IMPORTED — the
     stored code, underscores and all. Every other state on this screen is a
     sentence; these were the ones nobody had translated because the common
     case, RECEIVED, was handled by name and the rest fell through. */
  /* A review match's state, in words. NEEDS_REVIEW and EXACT_UNIQUE were being
     rendered as stored — the same defect as the revenue pill above, on a table
     Harlan reads when he is deciding whether a driver earned a $5 bonus. */
  var REVIEW_MATCH_WORDS = {
    MATCHED: 'Matched',
    NEEDS_REVIEW: 'Needs your eye',
    EXACT_UNIQUE: 'Exact match',
    REJECTED: 'Not a match',
    EARNED: 'Bonus earned',
    COMPLETE: 'Done',
    VOID: 'Voided'
  };

  var REVENUE_WORDS = {
    RECEIVED: 'Received',
    UNPAID: 'Not paid yet',
    PARTIAL: 'Part paid',
    AWAITING_CONFIRMATION: 'Waiting to be confirmed',
    ALREADY_IMPORTED: 'Already imported',
    IMPORTED: 'Imported',
    VOID: 'Voided'
  };

  function revenueCard(r) {
    var badge = r.needs_review ? '<span class="pill pill--bad">NEEDS REVIEW</span>'
      : (r.status === 'RECEIVED' ? '<span class="pill pill--assigned">RECEIVED</span>'
        : '<span class="pill pill--warn">' +
            esc(plainWords(REVENUE_WORDS, r.status)) + '</span>');
    return '<div class="rowcard">' +
      '<div class="rowcard-top"><strong>' + esc(r.customer_name || r.description || 'Revenue') + '</strong>' +
        '<span>$' + esc(r.amount_display) + '</span></div>' +
      '<p class="rowcard-meta">' + esc(r.occurred_date) + ' · ' + esc(r.source_type.replace(/_/g, ' ')) +
        (r.payment_method ? ' · ' + esc(r.payment_method) : '') + ' ' + badge + '</p>' +
      (r.status !== 'RECEIVED' && !r.needs_review
        ? '<p class="rowcard-meta">$' + esc(r.outstanding_display) + ' still owed</p>' : '') +
      (r.needs_review
        ? '<p class="rowcard-meta">Paid $' + esc(r.received_display) + ' against $' + esc(r.amount_display) +
            ' — the extra $' + esc(r.difference_display) + ' is not counted yet.</p>' +
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary btn--sm" data-act="revenue-classify" ' +
              'data-id="' + esc(r.id) + '">WHAT WAS THE EXTRA?</button></div>'
        : '') +
      /* CORRECT RECORD (data-repair-1, A): a past sale on the wrong customer. Quiet, and only on a past sale. */
      (r.source_type === 'PAST_SALE'
        ? '<div class="rowcard-actions"><button type="button" class="btn btn--quiet btn--sm" data-act="repair-sale" ' +
            'data-id="' + esc(r.id) + '">CORRECT RECORD</button></div>'
        : '') +
    '</div>';
  }

  /* Adding money that never went through a delivery. This has to be fast: the
     alternative is the owner inventing a fake order to record a real cash sale,
     which corrupts both the order book and the revenue figure. */
  function openRevenueSheet() {
    var today = HSFBusinessDate.today();
    /* ONE KEY PER OPENED SHEET (port of 0608caf, OS1). A SAVE whose reply was lost, tapped
       again, is the same sale: the server answers "already" instead of adding a second line. */
    var writeKey = 'rev-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    openSheet({
      title: 'Add revenue',
      subtitle: 'Money that did not come through a delivery in this app',
      okLabel: 'SAVE',
      focus: '#r_amount',
      body:
        fieldHtml('r_date', 'Date', today, { type: 'date' }) +
        fieldHtml('r_amount', 'Amount ($)', '', { inputmode: 'decimal' }) +
        /* SAID UNDER THE AMOUNT IT IS ABOUT (OS1 sheet-geometry). At the end of the form it was the
           sheet's last thing, and at 200% text with the keyboard up (the action bar then flows after
           the fields) its four lines plus the bar pushed Notes, the last field, off the top of the
           sheet when scrolled to the end. */
        '<p class="sub">A driver\u2019s personal tip is never HSF revenue and does not belong here.</p>' +
        selectHtml('r_received', 'Received?', 'YES', [
          { value: 'YES', label: 'Yes — the money is in' },
          { value: 'NO', label: 'No — still owed' },
          { value: 'PARTIAL', label: 'Partly' }
        ]) +
        fieldHtml('r_part', 'If partly, how much arrived ($)', '', { inputmode: 'decimal' }) +
        selectHtml('r_method', 'Payment method', '', ['', 'CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER']) +
        fieldHtml('r_who', 'Customer or description', '') +
        fieldHtml('r_note', 'Notes', '', { textarea: true, rows: 2 }),
      onSave: function () {
        if (!val('r_amount')) return Promise.reject(new Error('An amount is required.'));
        if (state.online === false) return Promise.reject(new Error('OFFLINE — nothing was saved.'));
        return api('/operator/revenue', {
          method: 'POST',
          body: {
            occurred_date: val('r_date'), amount: val('r_amount'),
            received: val('r_received'), received_amount: val('r_part') || null,
            payment_method: val('r_method') || null,
            customer_name: val('r_who') || null, description: val('r_who') || null,
            note: val('r_note') || null, source_type: 'MANUAL', write_key: writeKey
          }
        }).then(function (res) {
          toast((res.already ? 'Already recorded: $' : 'Recorded $') + res.amount_display);
          loadRevenue();
        });
      }
    });
  }

  /* RECORD PAST SALE (Revenue Truth 2).

     The owner's rule for a sale that already happened and never reached the app: what was ordered
     and how much money came in. That is all it asks. Name, date, payment, driver, tip and notes
     are there if known and never required. No address, no phone: a past sale is not an order, so
     it can never become route work, a staffing need or a customer text.

     If the same money was recorded within three days under a similar (or missing) name, the
     server answers POSSIBLE DUPLICATE and the sheet shows those rows. Saving again is a
     deliberate "this is a different sale". */
  function openPastSaleSheet() {
    var today = HSFBusinessDate.today();
    var idem = 'ps-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    var confirmDup = false;
    var drivers = [{ value: '', label: 'Not recorded' }].concat(
      (state.roster || []).filter(function (r) {
        var role = String(r.role || '').toUpperCase();
        return role === '' || role === 'DRIVER' || role === 'BOTH';
      }).map(function (r) { return { value: r.id, label: r.display_name }; }));
    openSheet({
      title: 'Record a past sale',
      subtitle: 'What was ordered, and the money that came in',
      okLabel: 'SAVE',
      focus: '#ps_pkg',
      body:
        selectHtml('ps_pkg', 'Order', 'SOPHOMORE', [
          { value: 'FRESHMAN', label: 'Freshman' },
          { value: 'SOPHOMORE', label: 'Sophomore' },
          { value: 'JUNIOR', label: 'Junior' },
          { value: 'SENIOR', label: 'Senior' },
          { value: 'CUSTOM', label: 'Custom / fill my space' }
        ]) +
        fieldHtml('ps_qty', 'How many', '1', { inputmode: 'numeric' }) +
        fieldHtml('ps_money', 'Money received ($)', '', { inputmode: 'decimal' }) +
        '<details class="det" style="margin-top:10px"><summary>More details (optional)</summary>' +
          fieldHtml('ps_name', 'Customer', '') +
          fieldHtml('ps_date', 'Date', today, { type: 'date' }) +
          selectHtml('ps_method', 'Paid by', '', ['', 'CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER']) +
          selectHtml('ps_driver', 'Driver', '', drivers) +
          fieldHtml('ps_due', 'Price, if different from what was paid ($)', '', { inputmode: 'decimal' }) +
          fieldHtml('ps_tip', 'Tip for the driver ($). Never counted as revenue', '', { inputmode: 'decimal' }) +
          fieldHtml('ps_note', 'Notes', '', { textarea: true, rows: 2 }) +
        '</details>' +
        '<div id="ps_dups"></div>' +
        '<p class="sub">No address or phone is needed. This does not create an order, a route stop ' +
          'or a customer message.</p>',
      onSave: function () {
        if (val('ps_money') === '') return Promise.reject(new Error('How much money came in? Enter 0 if it was free.'));
        if (state.online === false) return Promise.reject(new Error('OFFLINE — nothing was saved.'));
        return api('/operator/past-sale', { method: 'POST', body: {
          items: [{ package: val('ps_pkg'), quantity: Number(val('ps_qty') || 1) }],
          received: val('ps_money'),
          due: val('ps_due') || null, tip: val('ps_tip') || null,
          customer_name: val('ps_name') || null, occurred_date: val('ps_date') || today,
          payment_method: val('ps_method') || null, driver_id: val('ps_driver') || null,
          note: val('ps_note') || null, idempotency_key: idem,
          confirm_not_duplicate: confirmDup
        } }).then(function (res) {
          toast(res.already ? 'Already recorded' : 'Recorded ' + res.what + ' · $' + res.received_display);
          loadRevenue();
        }).catch(function (err) {
          var dups = err && err.payload && err.payload.error && err.payload.error.possible_duplicates;
          if (err && err.status === 409 && dups && dups.length) {
            confirmDup = true;
            var box = el('ps_dups');
            if (box) box.innerHTML = '<div class="rowcard"><span class="pill pill--warn">POSSIBLE DUPLICATE</span>' +
              '<p class="rowcard-meta">Already on file:</p>' +
              dups.map(function (x) {
                return '<p class="rowcard-meta">' + esc(x.date) + ' · ' + esc(x.customer_name || 'no name') +
                  ' · ' + esc(x.what || '') + ' · $' + esc(x.received_display) + '</p>';
              }).join('') +
              '<p class="rowcard-meta">If this is a different sale, press SAVE again.</p></div>';
            var e2 = new Error('This might already be recorded. Check the list below.');
            e2.handled = true;
            throw e2;
          }
          throw err;
        });
      }
    });
  }

  /* "WE ALREADY DELIVERED THIS."

     A real and recurring situation: a customer catches a driver at the barn, a
     phone dies mid-stop, somebody runs a load on a Tuesday. The order sits open
     forever, or somebody clicks through the normal flow until the app believes
     it watched a delivery it never saw.

     This is deliberately NOT a general-purpose DONE. A text sent by phone is
     ALREADY HANDLED. Money that turned up is MARK PAID. A wrong bill is CORRECT
     BALANCE. An off-app sale is ADD REVENUE. Each of those says something
     different about the world, and collapsing them into one button would make
     the record lie in a way nobody could later untangle.

     It records no timings at all, and says so on the sheet, because inventing
     them would put fiction into the evidence the app learns from. */
  function openPastDeliverySheet(orderId) {
    var today = HSFBusinessDate.today();
    openSheet({
      title: 'Record a past delivery',
      subtitle: 'For wood that was actually delivered without going through the app',
      okLabel: 'RECORD IT',
      focus: '#pd_date',
      body:
        fieldHtml('pd_date', 'When was it actually delivered?', today, { type: 'date' }) +
        selectHtml('pd_paid', 'Has the customer paid?', 'UNKNOWN', [
          { value: 'PAID', label: 'Yes — the money is in' },
          { value: 'UNPAID', label: 'No — still owed' },
          { value: 'UNKNOWN', label: 'I am not sure' }
        ]) +
        selectHtml('pd_method', 'How did they pay?', '', ['', 'CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER']) +
        fieldHtml('pd_amount', 'Price ($) — leave blank to use the order', '', { inputmode: 'decimal' }) +
        fieldHtml('pd_received', 'Money that came in ($) — leave blank if it was the price', '',
          { inputmode: 'decimal' }) +
        fieldHtml('pd_tip', 'Tip for the driver ($), if any. Never counted as revenue', '',
          { inputmode: 'decimal' }) +
        fieldHtml('pd_reason', 'Why is this being recorded by hand?', '') +
        '<p class="sub">No delivery time, loading time or driving time is recorded — ' +
          'nobody measured this one, so the app learns nothing about timing from it. ' +
          'If the money is already on file it will be matched, not added twice.</p>',
      onSave: function () {
        if (!val('pd_reason')) {
          return Promise.reject(new Error('Say in a few words why. It is the only ' +
            'explanation anybody will have later.'));
        }
        if (state.online === false) return Promise.reject(new Error('OFFLINE — nothing was saved.'));
        return api('/operator/past-delivery', { method: 'POST', body: {
          order_id: orderId,
          delivered_on: val('pd_date'),
          payment_state: val('pd_paid'),
          payment_method: val('pd_method') || null,
          amount: val('pd_amount') || null,
          received: val('pd_received') || null,
          tip: val('pd_tip') || null,
          reason: val('pd_reason')
        } }).then(function (res) {
          toast(res.already ? 'Already recorded' : 'Recorded as delivered ' + res.delivered_on);
          if (state.screen === 'orders') loadOrders();
          if (state.screen === 'money') loadRevenue();
        });
      }
    });
  }

  /* SPENDING, IN TWO FIELDS.

     The endpoint takes exactly two things and stamps the time itself, and the
     sheet is not allowed to grow past that. No category, no vendor, no
     receipt, no account. Every one of those would turn a thirty-second note
     into a bookkeeping chore, and a bookkeeping chore does not get done from a
     truck. What HSF gets is an honest partial record, which is worth more than
     a complete one nobody fills in. */
  function openExpenseSheet() {
    openSheet({
      title: 'Add an expense',
      subtitle: 'Money HSF spent. The time is recorded for you.',
      okLabel: 'SAVE',
      focus: '#x_amount',
      body:
        fieldHtml('x_amount', 'Amount ($)', '', { inputmode: 'decimal' }) +
        fieldHtml('x_what', 'What was it for?', '') +
        '<p class="sub">This is written down as spending. It is not a complete ' +
          'cost of doing business and nothing here calculates profit.</p>',
      onSave: function () {
        if (!val('x_amount')) return Promise.reject(new Error('An amount is required.'));
        if (!val('x_what')) return Promise.reject(new Error('Say what it was for.'));
        if (state.online === false) return Promise.reject(new Error('OFFLINE — nothing was saved.'));
        return api('/operator/expenses', {
          method: 'POST',
          body: { amount: val('x_amount'), description: val('x_what') }
        }).then(function (res) {
          toast(res.already ? 'Already recorded' : ('Recorded $' + res.amount_display));
          loadExpenses();
        });
      }
    });
  }

  /* Deciding what an unexplained overpayment was. Until this happens the money
     is not in any total, which is the point. */
  function openClassifySheet(id) {
    openSheet({
      title: 'What was the extra?',
      subtitle: 'It is not counted as revenue until you say',
      okLabel: 'SAVE',
      body:
        selectHtml('c_class', 'The difference was', 'DRIVER_TIP', [
          { value: 'DRIVER_TIP', label: 'A tip for the driver — not HSF revenue' },
          { value: 'HSF_REVENUE', label: 'HSF revenue — count it' },
          { value: 'OTHER', label: 'Something else — do not count it' }
        ]) +
        fieldHtml('c_note', 'Note (optional)', '', { textarea: true, rows: 2 }),
      onSave: function () {
        return api('/operator/revenue', {
          method: 'POST',
          body: { id: id, classify: val('c_class'), note: val('c_note') || null }
        }).then(function (res) {
          toast(res.counted_as_revenue ? 'Counted as HSF revenue' : 'Recorded — not counted as revenue');
          loadRevenue();
        });
      }
    });
  }

  function openLegacyImportSheet() {
    openSheet({
      title: 'Import legacy revenue',
      subtitle: 'Paste rows straight from the sheet',
      okLabel: 'IMPORT',
      focus: '#l_text',
      body:
        fieldHtml('l_sheet', 'Sheet name', '2026') +
        fieldHtml('l_text', 'Paste rows (Name, Date, Details, Review?, Order, Due, Paid)', '',
          { textarea: true, rows: 8 }) +
        '<p class="sub">Rows already imported are skipped. Where Paid is more than Due, ' +
          'only the Due amount is counted and the difference waits for you to say what it was.</p>',
      onSave: function () {
        if (!val('l_text')) return Promise.reject(new Error('Paste the rows first.'));
        return api('/operator/revenue-import', {
          method: 'POST',
          body: {
            workbook_id: 'reveune-track', sheet_name: val('l_sheet') || '2026', text: val('l_text')
          }
        }).then(function (res) {
          openInfo('Import finished',
            '<p>' + res.imported + ' imported, ' + res.skipped_or_duplicate + ' skipped as already present.</p>' +
            '<p class="sub">' + esc(res.note) + '</p>');
          loadRevenue();
        });
      }
    });
  }

  /* PER-DRIVER MONEY, IN THE REAL TAB (5.0H.16, Gate 5).

     `/operator/money-by-driver` has existed with tests and zero UI callers
     since 5.0H.13. The Operator's question at 6pm is not "how much money is
     out there" in global buckets — it is "this driver is standing in front of
     me, what should they be handing over". That card now leads the tab; the
     existing buckets stay underneath for the exceptions that need chasing.

     Loaded in the SAME request cycle as the buckets so the two halves of the
     screen can never disagree about the same day. */
  function loadMoney(date) {
    var forDate = date || todayIso();
    api('/operator/money-by-driver?date=' + encodeURIComponent(forDate))
      .then(function (byDriver) { paintDriverMoney(byDriver); })
      .catch(function (err) {
        var host = el('driverMoneyBody');
        if (host) host.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      });

    api('/operator/money' + (date ? '?date=' + encodeURIComponent(date) : ''))
      .then(function (d) {
        var s = d.summary;
        state.moneyOpen = (d.needs_action_now || []).length;
        /* The four states, counted apart on the server (5.0H.73). */
        state.moneyStates = d.money_states || null;
        /* What is actually owed on those rows, so the headline can lead with
           the number rather than a count. */
        var owedCents = (d.needs_action_now || []).reduce(function (n, r) {
          var due = Number(r.due_cents);
          /* The server sends `verified_amount_cents`; this read `verified_cents`, which is
             always undefined, so the headline was the gross amount due and never came down when
             a customer part-paid (MB1). */
          var got = Number(r.verified_amount_cents === null || r.verified_amount_cents === undefined
            ? 0 : r.verified_amount_cents);
          return n + (Number.isFinite(due) ? Math.max(0, due - (Number.isFinite(got) ? got : 0)) : 0);
        }, 0);
        state.moneyOwedDisplay = owedCents > 0 ? (owedCents / 100).toFixed(2) : null;

        /* TWO DIFFERENT PROBLEMS, WHICH THIS SCREEN USED TO PILE INTO ONE LIST
           (5.0H.56 continuation, Item 8).

           A delivery from last Saturday that has not been paid for is money
           somebody owes HSF, and the job is to go and get it. A delivery from
           four months ago sitting in the same list is almost never that — it is
           paperwork that never got closed, and the job is to work out what
           actually happened and write it down.

           Putting them together produced the headline nobody could act on: a
           big outstanding figure that is mostly ancient, so it never goes down,
           so it stops meaning anything. Splitting them costs nothing and
           changes no accounting: every row is still the same row with the same
           amount and the same three buttons. What changes is which pile it is
           in and what the words above the pile ask Harlan to do.

           THIRTY DAYS is the line, because it is roughly a month of Saturdays.
           A row older than that has survived four chances to be collected in
           person, which is the evidence that it is not going to be. */
        var STALE_DAYS = 30;
        var todayMs = new Date(todayIso() + 'T12:00:00').getTime();
        var ageDays = function (r) {
          var t = new Date(String(r.route_date || '') + 'T12:00:00').getTime();
          return isFinite(t) ? Math.round((todayMs - t) / 86400000) : 0;
        };
        var owedNow = (d.needs_action_now || []).filter(function (r) { return ageDays(r) <= STALE_DAYS; });
        var toSortOut = (d.needs_action_now || []).filter(function (r) { return ageDays(r) > STALE_DAYS; });
        var sumOf = function (rows) {
          return rows.reduce(function (n, r) {
            var due = Number(r.due_cents), got = Number(r.verified_cents || 0);
            return n + (Number.isFinite(due) ? Math.max(0, due - (Number.isFinite(got) ? got : 0)) : 0);
          }, 0);
        };
        state.moneyOwedNowDisplay = (sumOf(owedNow) / 100).toFixed(2);
        state.moneyToSortOutDisplay = (sumOf(toSortOut) / 100).toFixed(2);
        state.moneyToSortOutCount = toSortOut.length;
        paintMoneyHead();
        var bucket = function (title, rows, cls) {
          if (!rows.length) return '<div class="bucket"><h3>' + title + ' (0)</h3><p class="empty">Nothing here.</p></div>';
          return '<div class="bucket"><h3>' + title + ' (' + rows.length + ')</h3>' +
            rows.map(function (r) {
              return '<div class="ordercard">' +
                '<div class="ordercard-head"><strong>' + esc(r.customer_name) + '</strong>' +
                  '<span class="pill">' + esc(r.method || 'NO METHOD') + '</span>' +
                  (r.reason ? '<span class="pill pill--warn">' + esc(r.reason) + '</span>' : '') +
                  '<span class="pill">' + esc(r.route_date) + '</span></div>' +
                '<p class="sub">Due $' + esc(r.due_display) +
                  (r.verified_display ? ' · verified $' + esc(r.verified_display) : ' · no verified amount') +
                  ' · ' + esc(r.driver_name || 'no driver') + '' + '</p>' +
                '<div style="margin-top:8px">' +
                  '<button type="button" class="btn btn--ok btn--sm" data-act="money" data-stop="' + esc(r.route_stop_id) + '" data-money="CASH_RECEIVED" data-due="' + esc(r.due_cents) + '">MARK CASH/CHECK RECEIVED</button>' +
                  '<button type="button" class="btn btn--sm" data-act="money" data-stop="' + esc(r.route_stop_id) + '" data-money="ELECTRONIC_VERIFIED" data-due="' + esc(r.due_cents) + '">VERIFY ELECTRONIC</button>' +
                  '<button type="button" class="btn btn--quiet btn--sm" data-act="money" data-stop="' + esc(r.route_stop_id) + '" data-money="UNPAID_RESOLVED">RESOLVE UNPAID</button>' +
                '</div>' +
              '</div>';
            }).join('') + '</div>';
        };
        el('moneyBody').innerHTML =
          '<section class="card"><div class="kpis">' +
            '<div class="kpi"><div class="kpi-label">Expected HSF revenue</div><div class="kpi-value">$' + esc(s.expected_display) + '</div></div>' +
            '<div class="kpi kpi--ok"><div class="kpi-label">Reconciled</div><div class="kpi-value">$' + esc(s.reconciled_display) + '</div></div>' +
            '<div class="kpi kpi--warn"><div class="kpi-label">Needs attention</div><div class="kpi-value">$' + esc(s.needs_attention_display) + '</div></div>' +
          '</div>' +
          '<p class="sub">Driver tips are never HSF revenue and never appear here.</p></section>' +
          '<section class="card">' +
            /* The words say what to DO with each pile, not what state a row is
               in. "Needs action now" was true of both and told Harlan nothing
               about which action. */
            bucket('GO AND COLLECT THIS — the last ' + STALE_DAYS + ' days', owedNow) +
            (toSortOut.length
              ? bucket('OLDER THAN ' + STALE_DAYS + ' DAYS — work out what happened',
                       toSortOut)
              : '') +
            bucket('RETURNING WITH DRIVER', d.returning_with_driver) +
            '<details class="det" style="margin-top:16px"><summary>RECONCILED (' + d.reconciled.length + ') — collapsed because it is fine</summary>' +
              bucket('Reconciled', d.reconciled) + '</details>' +
          '</section>';
      })
      .catch(function (err) { el('moneyBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  /* "I DON'T KNOW" (owner-review-train-3, owner 2026-10-08: "an option, I don't know, I'm not going to put it in"). Wherever the owner
     is asked for an amount he can say he does not know it: nothing is recorded, the sheet closes, and the item stays on the
     list as unknown, which is what it is. Never a guessed number, never a zero. */
  function dontKnowHtml() {
    return '<button type="button" class="btn btn--quiet btn--sm dontknow" data-act="dont-know">I DON\u2019T KNOW, LEAVE IT BLANK</button>' +
      '<p class="sub dontknow-note">Nothing is recorded. It stays on the list as unknown until you do know.</p>';
  }

  function moneyAction(btn) {
    var stop = btn.getAttribute('data-stop');
    var action = btn.getAttribute('data-money');
    var body = { route_stop_id: stop, action: action };
    if (action === 'ELECTRONIC_VERIFIED') {
      var suggested = btn.getAttribute('data-due') || '';
      openSheet({
        title: 'How much actually arrived?',
        subtitle: 'What you can see in the account, not what was expected',
        okLabel: 'RECORD IT',
        focus: '#verifyAmt',
        body: fieldHtml('verifyAmt', 'Amount received ($)',
          suggested ? (Number(suggested) / 100).toFixed(2) : '', { inputmode: 'decimal' }) + dontKnowHtml(),
        onSave: function () {
          var cents = Math.round(Number(String(val('verifyAmt')).replace(/[^0-9.]/g, '')) * 100);
          if (!isFinite(cents)) return Promise.reject(new Error('Enter an amount.'));
          body.amount_cents = cents;
          return api('/operator/money', { method: 'POST', body: body })
            .then(function (r) { moneyRecorded(r); renderMoney(); });
        }
      });
      return;
    }

    /* RESOLVE UNPAID HAS TO SAY WHAT HAPPENED (5.0H.21).

       This posted a bare UNPAID_RESOLVED, and the server booked the full order
       value as received — so one tap on a customer who had not paid recorded
       that they paid in full. There are two real outcomes and the app cannot
       guess which, so it asks. */
    if (action === 'UNPAID_RESOLVED') {
      var owed = btn.getAttribute('data-due') || '';
      openSheet({
        title: 'What happened with this one?',
        subtitle: 'Marking it resolved without saying used to record it as paid in full',
        okLabel: 'RECORD IT',
        body:
          '<div class="rowcard-actions" style="margin-bottom:12px">' +
            '<button type="button" class="btn btn--ok" id="unpaidGot">THEY PAID</button>' +
            '<button type="button" class="btn btn--quiet" id="unpaidOff">WRITE IT OFF</button>' +
          '</div>' +
          '<div id="unpaidAmtWrap" hidden>' +
            fieldHtml('unpaidAmt', 'How much did they pay ($)',
              owed ? (Number(owed) / 100).toFixed(2) : '', { inputmode: 'decimal' }) +
            dontKnowHtml() +
          '</div>' +
          '<p class="sub" id="unpaidPick">Pick one.</p>',
        onSave: function () {
          if (!unpaidChoice) return Promise.reject(new Error('Pick THEY PAID or WRITE IT OFF.'));
          body.resolution = unpaidChoice;
          if (unpaidChoice === 'COLLECTED') {
            var cents = Math.round(Number(String(val('unpaidAmt')).replace(/[^0-9.]/g, '')) * 100);
            if (!isFinite(cents) || cents <= 0) return Promise.reject(new Error('Enter what they paid.'));
            body.amount_cents = cents;
          }
          return api('/operator/money', { method: 'POST', body: body })
            .then(function (r) {
              if (r && r.ledger_warning) {
                openInfo('Recorded — but the books did not follow',
                  '<p>' + esc(r.ledger_warning) + '</p>');
              } else {
                toast(unpaidChoice === 'COLLECTED' ? 'Recorded as paid' : 'Written off');
              }
              renderMoney();
            });
        }
      });
      var unpaidChoice = null;
      var pick = function (which) {
        unpaidChoice = which;
        var wrap = el('unpaidAmtWrap');
        if (wrap) wrap.hidden = which !== 'COLLECTED';
        var note = el('unpaidPick');
        if (note) {
          note.textContent = which === 'COLLECTED'
            ? 'Recorded as money HSF actually received.'
            : 'Recognised as nothing. The delivery still happened; the money did not.';
        }
        var got = el('unpaidGot'), off = el('unpaidOff');
        if (got) got.classList.toggle('btn--ok', which === 'COLLECTED');
        if (off) off.classList.toggle('btn--primary', which === 'WRITTEN_OFF');
      };
      if (el('unpaidGot')) el('unpaidGot').addEventListener('click', function () { pick('COLLECTED'); });
      if (el('unpaidOff')) el('unpaidOff').addEventListener('click', function () { pick('WRITTEN_OFF'); });
      return;
    }

    /* RECORDING CASH ALWAYS ASKS HOW MUCH (5.0H.21).

       This asked only when the button carried a suggested figure, so every
       other CASH/CHECK RECEIVED button — including the one on each NEEDS ACTION
       row — posted with no amount, and the server fell back to booking the FULL
       delivery value as received. One click on a customer reported UNPAID
       therefore marked them paid in full, which is exactly the hole the
       resolution sheet was added to close, still open one row away.

       Cash is counted by a person. Asking what they counted is the entire
       control. (Codex audit round 3, 5.0H.21.) */
    if (action === 'CASH_RECEIVED') {
      var rest = btn.getAttribute('data-due') || '';
      openSheet({
        title: 'How much did you take?',
        subtitle: 'The TOTAL recognised for this delivery, not just the top-up',
        okLabel: 'RECORD IT',
        focus: '#cashAmt',
        body: fieldHtml('cashAmt', 'Total received ($)',
          rest ? (Number(rest) / 100).toFixed(2) : '', { inputmode: 'decimal' }) + dontKnowHtml(),
        onSave: function () {
          var cents = Math.round(Number(String(val('cashAmt')).replace(/[^0-9.]/g, '')) * 100);
          if (!isFinite(cents) || cents < 0) return Promise.reject(new Error('Enter an amount.'));
          body.amount_cents = cents;
          return api('/operator/money', { method: 'POST', body: body })
            .then(function (r) { moneyRecorded(r); renderMoney(); });
        }
      });
      return;
    }

    api('/operator/money', { method: 'POST', body: body })
      .then(function (r) { moneyRecorded(r); renderMoney(); })
      .catch(function (err) { toast('Failed: ' + err.message); });
  }

  /* "RECORDED" IS ONLY TRUE IF THE LEDGER MOVED TOO (5.0H.21).

     The server reconciles the stop and then mirrors it into the revenue ledger.
     A failure in that second step used to be swallowed — 200, ledger_entry
     null, screen says "Recorded" — so the stop could read reconciled while the
     season's totals never moved, and nobody would find out until the two were
     compared by hand months later. Now it says so, loudly, once. */
  function moneyRecorded(res) {
    if (res && res.ledger_warning) {
      openInfo('Recorded — but the books did not follow',
        '<p>' + esc(res.ledger_warning) + '</p>');
      return;
    }
    toast('Recorded');
  }

  /* ---------- PROBLEMS ---------- */

  function renderProblems(head) {
    el('main').innerHTML = (head || '') + '<section class="card"><h2>Problems</h2>' +
      '<p class="muted">Only things that may need you. A normal successful delivery never appears here.</p>' +
      '<div id="probBody"><p class="empty">Loading…</p></div></section>';
    api('/operator/problems?status=OPEN').then(function (d) {
      el('probBody').innerHTML = d.problems.length
        ? d.problems.map(function (p) {
            return '<div class="ordercard">' +
              '<div class="ordercard-head"><strong>' +
                esc(plainWords(PROBLEM_WORDS, p.type)) + '</strong>' +
                '<span class="pill ' + (p.severity === 'CRITICAL' ? 'pill--bad' : 'pill--warn') + '">' + esc(p.severity) + '</span>' +
                (p.customer_name ? '<span class="pill">' + esc(p.customer_name) + '</span>' : '') +
                (p.route_date ? '<span class="pill">' + esc(p.route_date) + '</span>' : '') + '</div>' +
              '<p class="sub">' + esc(p.message || '') + (p.driver_name ? ' · ' + esc(p.driver_name) : '') + '</p>' +
              '<div style="margin-top:8px">' + btnHtml('RESOLVE', 'resolve', p.id, 'btn--ok btn--sm') + '</div>' +
            '</div>';
          }).join('')
        : '<p class="empty">Nothing open. Routine deliveries stay quiet by design.</p>';
      refreshBadge(d.open_count);
    }).catch(function (err) { el('probBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  function resolveProblem(id) {
    openSheet({
      title: 'Resolve this problem',
      subtitle: 'A note helps whoever reads this later',
      okLabel: 'RESOLVE',
      focus: '#resNote',
      body: fieldHtml('resNote', 'What happened? (optional)', '', { textarea: true, rows: 3 }),
      onSave: function () {
        return api('/operator/problems', {
          method: 'POST',
          body: { exception_id: id, action: 'RESOLVE', note: val('resNote') || null }
        }).then(function () { toast('Resolved'); renderProblems(); });
      }
    });
  }

  function refreshBadge(n) {
    var b = el('probBadge');
    if (!b) return;
    if (n) { b.textContent = n; b.hidden = false; } else { b.hidden = true; }
  }

  /* ---------- MORE: standards, availability, reviews, photos, export ---------- */

  /* ---------- MORE ----------

     Was one enormous page holding devices, roster, standards, availability,
     reviews, photos and export all at once. That is a filing cabinet with every
     drawer open. Now it is a menu, and each item is its own page you can back
     out of. */

  /* MORE is administration and learning. Anything you touch WHILE getting the
     trucks out — availability, who is driving, which truck — belongs in ROUTES,
     because that is where you are standing when you need it. Burying the
     availability round three taps deep under a settings menu was the single
     most-reported annoyance in the 5.0G layout. */
  var MORE_ITEMS = [
    { id: 'messages',  title: 'Customer messages', hint: 'Every text owed: day-before, follow-ups, reorders' },
    { id: 'learn',     title: 'Guided tutorial', hint: 'What each control really does' },
    { id: 'standards', title: 'Package & pricing', hint: 'One save updates everything' },
    { id: 'preferred', title: 'Preferred drivers', hint: 'Who gets asked first' },
    { id: 'reviews',   title: 'Reviews', hint: 'Google reviews and $5 credits' },
    { id: 'photos',    title: 'Completion photos', hint: 'What drivers recorded' },
    { id: 'problems',  title: 'Problems', hint: 'Anything still open' },
    { id: 'health',    title: 'System health', hint: 'One screen: is anything wrong?' },
    { id: 'packet',    title: 'Print Saturday', hint: 'The day on paper, for when the app is not there' },
    { id: 'manualday', title: 'Record a manual day', hint: 'A Saturday HSF did not watch' },
    { id: 'notifs',    title: 'Notifications', hint: 'Buzz this phone when something cannot wait' },
    { id: 'sources',   title: 'Order sources', hint: 'Website and backup form intake' },
    { id: 'databackup', title: 'Data & backup', hint: 'Is everything safe, and get a copy' },
    { id: 'learning',  title: 'What Saturdays taught', hint: 'Timings worth acting on, and what was set aside' },
    { id: 'demand',    title: 'Demand & supply', hint: 'Wood coming up, and whether the days are getting tight' },
    { id: 'display',   title: 'Display info', hint: 'What this phone is doing with the screen and the text size' },
    { id: 'data',      title: 'Raw rows', hint: 'Every table, one at a time' },
    { id: 'devices',   title: 'Devices & security', hint: 'Phones that can sign in' },
    { id: 'preview',   title: 'Preview the Driver app', hint: 'Click through it — nothing counts' },
    { id: 'about',     title: 'About', hint: 'Build and version' }
  ];

  /* The route-operating tools, reachable from inside ROUTES. */
  var ROUTE_TOOLS = [
    { id: 'avail',   title: 'Availability', hint: 'Ask, and record who answered' },
    { id: 'drivers', title: 'Drivers & trucks', hint: 'Roster, training, pairing, capacity' }
  ];

  /* LEARN OPERATOR — the place to be wrong for free.

     What Harlan needs is not a tour of the buttons; it is one run through a
     whole delivery day where a mistake costs nothing. Every step says what the
     tap really does AND what it does not do, because the second half is what
     stops a wrong assumption becoming a habit — "I pressed send, so the
     customer was texted" is the expensive one. */
  function loadLearn() {
    api('/operator/practice').then(function (d) {
      el('learnBody').innerHTML =
        '<section class="card">' +
          /* THE LABEL IS THE FIRST THING, because the previous version of this
             called itself Practice Mode and was a checklist that watched
             itself. Somebody reading this needs to know what they are getting
             before they rely on it for a Saturday. */
          '<div class="note-inline"><strong>GUIDED TUTORIAL — NOT A REHEARSAL.</strong><br>' +
            esc(d.what_it_does) + '</div>' +
          '<div class="reread"><strong>What it does not do:</strong> ' +
            esc(d.what_it_does_not_do) + '</div>' +
          (d.started
            ? '<p class="sub">Your sandbox: ' +
                Object.keys(d.sandbox_rows || {}).map(function (k) {
                  return d.sandbox_rows[k] + ' ' + k;
                }).join(', ') + '. All labelled PRACTICE, all yours, none of it reachable ' +
                'from the planner.</p>'
            : '<p class="sub">Starting builds a small sandbox — three practice orders, two ' +
              'practice drivers, a truck — for you to look at while you read.</p>') +
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary btn--big" data-act="learn-start">' +
              (d.started ? 'START AGAIN' : 'BUILD MY SANDBOX') + '</button>' +
            (d.started
              ? '<button type="button" class="btn btn--quiet" data-act="learn-reset">REMOVE IT</button>'
              : '') +
          '</div>' +
        '</section>' +

        '<section class="card"><h3>What each control really does</h3>' +
          (d.steps || []).map(function (st, i) {
            return '<details class="det" open>' +
              '<summary>' + (i + 1) + '. ' + esc(st.title) +
                (st.where ? ' — ' + esc(st.where) : '') + '</summary>' +
              '<p>' + esc(st.what) + '</p>' +
              '<p class="sub"><strong>Really does:</strong> ' + esc(st.really) + '</p>' +
              '<div class="reread"><strong>Does NOT do:</strong> ' + esc(st.not) + '</div>' +
            '</details>';
          }).join('') +
        '</section>' +

        '<section class="card"><h3>Before you rely on this</h3>' +
          '<p class="sub">' + esc(d.readiness_impact) + '</p>' +
        '</section>';
    }).catch(function (err) {
      el('learnBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>';
    });
  }


  /* MORE IS A DRAWER, NOT A DASHBOARD.

     Eleven items in one flat list is a list nobody reads; you scan it every
     time because you never learn where anything is. Four groups, in the order
     they come up in a year: the people and trucks change most, prices change
     occasionally, records get exported rarely, and About is looked at when
     something is wrong. */
  var MORE_GROUPS = [
    /* FIRST, ALONE, AND ALMOST NEVER NEEDED. The launch runbook sends the owner
       here and nowhere else when something looks wrong, so it must not be buried
       among settings. */
    { title: 'Is anything wrong?', ids: ['health'] },
    /* SECOND, AND FOR THE SATURDAY THE APP IS NOT THERE (5.0H.78). Printing the
       day is a Friday-night job and is nobody's idea of a setting, so it does
       not belong under Data & backup with the exports. It belongs next to the
       other thing you go to MORE for when you are worried. */
    { title: 'If the app is not there', ids: ['packet'] },
    { title: 'Customers', ids: ['messages'] },
    { title: 'This phone', ids: ['notifs'] },
    { title: 'Drivers & trucks', ids: ['drivers', 'avail', 'preferred', 'photos', 'preview'] },
    { title: 'Prices', ids: ['standards'] },
    { title: 'Data & backup', ids: ['manualday', 'databackup', 'learning', 'sources', 'reviews', 'problems', 'data'] },
    /* DELIBERATELY NOT ON TODAY. A diagnostic is something you go and find
       when a screen is misbehaving, not something that sits on the screen you
       open to run a Saturday. */
    { title: 'About', ids: ['about', 'devices', 'display', 'learn'] }
  ];

  /* The VAPID public key, as the byte array `pushManager.subscribe` wants. Not
     a secret: it is the half that identifies HSF to the push service, and the
     private half is a Cloudflare secret that appears nowhere in this app. */
  var VAPID_PUBLIC_KEY_B64 =
    'BKe2kySdYS2JGKnwh0gk6PgzzIqib5NsYgfdOlv7jP6h_Iq5p66CxSzIAFO_N_MaceVQtHFS37GiWrrsw_jmzjU';
  function VAPID_PUBLIC_KEY_BYTES() {
    var s = VAPID_PUBLIC_KEY_B64.replace(/-/g, '+').replace(/_/g, '/');
    var pad = s + '='.repeat((4 - (s.length % 4)) % 4);
    var bin = atob(pad);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* THE HOME SCREEN STEP, AS STEPS (notify-lyle-1). iPhone delivers web push only to an app added to
     the Home Screen (iOS 16.4+), and only after the prompt is accepted from inside that app. */
  function installStepsHtml() {
    return '<ol class="steps" id="notifSteps">' +
      '<li>In Safari, tap <strong>Share</strong> (the square with the arrow).</li>' +
      '<li>Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>' +
      '<li>Open HSF Operator from the new icon and sign in with your PIN.</li>' +
      '<li>Come back here (the <strong>Alerts</strong> button at the top) and tap ' +
        '<strong>TURN ON NOTIFICATIONS</strong>, then <strong>Allow</strong>.</li>' +
      '<li>Tap <strong>SEND A TEST TO THIS PHONE</strong>.</li>' +
    '</ol>';
  }

  /* ON OR OFF, IN THE HEADER (notify-lyle-1). Worked out on the phone with no request: the
     permission, the subscription, and whether HSF confirmed it the last time this screen asked. */
  function setAlertsServerOk(on) {
    try { if (on) localStorage.setItem('hsf_operator_alerts_ok', String(state.identity || '1')); else localStorage.removeItem('hsf_operator_alerts_ok'); }
    catch (e) { /* private mode: the chip just says off */ }
    paintAlertsChip();
  }
  function paintAlertsChip() {
    var b = el('alertsBtn');
    if (!b) return;
    var set = function (on) {
      b.textContent = on ? 'Alerts on' : 'Alerts off';
      b.setAttribute('data-on', on ? '1' : '0');
      b.classList.toggle('alerts-chip--off', !on);
      /* Only a problem shows outside the menu: a small mark on the Menu button while alerts are off. */
      var mb = el('menuBtn'); if (mb) mb.setAttribute('data-alerts-off', on ? '0' : '1');
    };
    var serverOk = false;
    try { serverOk = !!localStorage.getItem('hsf_operator_alerts_ok'); } catch (e) { serverOk = false; }
    if (!serverOk || !('Notification' in window) || !('serviceWorker' in navigator) ||
        Notification.permission !== 'granted') { set(false); return; }
    navigator.serviceWorker.getRegistration('/operator/')
      .then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; })
      .then(function (sub) { set(!!sub); })
      .catch(function () { set(false); });
  }

  function renderMore() {
    var byId = {};
    MORE_ITEMS.concat(ROUTE_TOOLS).forEach(function (m) { byId[m.id] = m; });
    el('main').innerHTML =
      '<section class="card"><h2>More</h2>' +
        '<p class="sub">Settings and records. The three things you do on a delivery ' +
          'day are on the tabs at the bottom.</p></section>' +
      MORE_GROUPS.map(function (g) {
        var items = g.ids.map(function (id) { return byId[id]; }).filter(Boolean);
        if (!items.length) return '';
        return '<section class="card"><h2>' + esc(g.title) + '</h2><div class="menu">' +
          items.map(function (m) {
            return '<button type="button" class="menu-item" data-act="more-open" data-id="' +
              esc(m.id) + '"><span><strong>' + esc(m.title) + '</strong>' +
              '<span>' + esc(m.hint) + '</span></span></button>';
          }).join('') + '</div></section>';
      }).join('');
  }

  function moreHeader(title) {
    /* Back goes where you came FROM. Opening Availability from ROUTES and being
       returned to a settings menu is how you lose your place mid-job. */
    var fromRoutes = ROUTE_TOOLS.some(function (t) { return t.title === title; });
    return '<section class="card">' +
      '<button type="button" class="btn btn--quiet btn--sm" data-act="' +
        (fromRoutes ? 'back-routes' : 'more-back') + '">‹ ' +
        (fromRoutes ? 'Routes' : 'More') + '</button>' +
      '<h2 style="margin-top:8px">' + esc(title) + '</h2></section>';
  }

  /* DEMAND & SUPPLY.
   *
   * An owner screen, not a Saturday screen — which is why it lives behind MORE
   * and why nothing on it is ever a task. Harlan opens it when he is thinking
   * about the business, and it should tell him three separate things without
   * blurring them into one:
   *
   *   how much wood is already promised     (a real number, from real orders)
   *   whether the days are getting tight    (counted, not felt)
   *   whether that says anything about price (usually: not yet)
   *
   * The hardest part of this screen is what it refuses to say. It will not tell
   * him how much wood to buy, because that needs to know what is in the barn
   * and nobody counts it. It will not name a new price, because HSF cannot see
   * anybody who looked at the website and decided not to order. Both refusals
   * are written on the screen rather than left as silence, so he knows the
   * difference between "we checked and it is fine" and "we cannot see that". */
  function loadDemand() {
    api('/operator/demand').then(function (r) {
      /* The body is the answer (B1): api() resolves the parsed body itself. */
      var d = r && r.scheduled_demand ? r : null;
      if (!d) { el('demandBody').innerHTML = '<p class="err">Could not load.</p>'; return; }

      var money = function (c) { return '$' + (Number(c || 0) / 100).toFixed(2); };
      var dayRows = (d.scheduled_demand.days || []).slice(0, 6).map(function (x) {
        return '<li><strong>' + esc(satDateWords(x.date)) + '</strong> — ' +
          x.orders + ' order' + (x.orders === 1 ? '' : 's') + ' · ' +
          /* Juniors, not "JE". The optimizer thinks in junior-equivalents; Harlan
             thinks in Juniors, and this screen is for Harlan. */
          x.junior_equivalents + ' Juniors of wood · about ' +
          x.stacked_cuft + ' stacked ft³' +
          '</li>';
      }).join('');

      var t = d.scheduled_demand.total;
      var p = d.capacity_pressure;

      el('demandBody').innerHTML =
        '<section class="card"><h2>Wood already promised</h2>' +
          (dayRows
            ? '<ul class="oc-list">' + dayRows + '</ul>' +
              '<p class="sub"><strong>' + esc(t.orders) + ' orders · ' +
                esc(t.cord_equivalent) + ' stacked cords</strong> over the next few weeks ' +
                '(' + esc(t.stacked_cuft) + ' ft³, ' + esc(money(t.revenue_cents)) + ' booked).</p>'
            : '<p class="sub">Nothing scheduled yet.</p>') +
          '<p class="sub">' + esc(d.wood.reminder) + ' ' + esc(d.wood.buying) + '</p>' +
          /* The refusal, on the screen. */
          '<p class="sub sub--quiet">This is wood going OUT, not wood to buy — ' +
            'HSF does not count what is already in the barn.</p>' +
        '</section>' +

        '<section class="card"><h2>Are the days getting tight?</h2>' +
          (p.delivery_days_run
            ? '<p class="sub">' + esc(p.days_that_could_not_fit_everyone) + ' of the last ' +
                esc(p.delivery_days_run) + ' delivery days could not fit everyone.' +
                (p.customers_moved
                  ? ' ' + esc(p.customers_moved) + ' customer' +
                    (p.customers_moved === 1 ? '' : 's') + ' moved to another day (' +
                    esc(money(p.value_moved_cents)) + ').'
                  : '') + '</p>'
            : '<p class="sub">No delivery days recorded yet.</p>') +
          (p.customers_still_owed_a_call
            ? '<p class="sub"><strong>' + esc(p.customers_still_owed_a_call) +
                ' still need a call about their new date.</strong></p>'
            : '') +
          '<p class="sub sub--quiet">' + esc(p.note) + '</p>' +
        '</section>' +

        '<section class="card"><h2>Pricing</h2>' +
          '<p class="sub"><strong>' + esc(d.pricing.headline) + '</strong></p>' +
          '<p class="sub">' + esc(d.pricing.detail) + '</p>' +
          (d.pricing.cannot_say
            ? '<p class="sub sub--quiet">What HSF cannot see: ' +
                esc(d.pricing.cannot_say) + '</p>'
            : '') +
          '<p class="sub sub--quiet">Prices on the website are changed on the ' +
            'website. This app never changes them, and never changes a price on ' +
            'its own.</p>' +
        '</section>';
    }).catch(function (err) {
      el('demandBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>';
    });
  }

  /* WHAT THIS PHONE IS DOING WITH THE SCREEN (5.0H.58, Phase 5).

     Written because the honest answer to "the text is too big and things are
     cut off" was, until now, a guess. Somebody reading this on a real iPhone
     in Safari can copy nine facts that between them explain every layout
     complaint: how wide the page thinks it is, how wide the visual viewport
     is (they differ when the keyboard is up), the page zoom, whether the app
     is installed to the home screen, the orientation, the notch insets, the
     pixel ratio, and — the one that matters most here — the computed root and
     body text size, which is what the whole stylesheet is now measured in.

     NOTHING ABOUT THE BUSINESS IS IN IT. No customer, no driver, no order, no
     token, no address. It is nine numbers about a piece of glass. */
  function displayInfo() {
    var d = document.documentElement;
    var cs = window.getComputedStyle ? getComputedStyle(d) : null;
    var bodyCs = window.getComputedStyle ? getComputedStyle(document.body) : null;
    var vv = window.visualViewport || null;
    var standalone = false;
    try {
      standalone = (window.matchMedia &&
        window.matchMedia('(display-mode: standalone)').matches) ||
        window.navigator.standalone === true;
    } catch (e) { standalone = false; }
    var orient = '';
    try { orient = (screen.orientation && screen.orientation.type) || ''; } catch (e) { orient = ''; }
    var prop = function (name) {
      try { return (cs ? cs.getPropertyValue(name) : '').trim() || '0px'; } catch (e) { return '0px'; }
    };
    var nav = el('tabs');
    return {
      window: window.innerWidth + ' x ' + window.innerHeight + ' css px',
      visual_viewport: vv ? (Math.round(vv.width) + ' x ' + Math.round(vv.height) +
        ' css px, offset top ' + Math.round(vv.offsetTop)) : 'not reported',
      page_zoom: vv ? String(Math.round(vv.scale * 100) / 100) : 'not reported',
      device_pixel_ratio: String(window.devicePixelRatio || 1),
      installed_to_home_screen: standalone ? 'yes' : 'no',
      orientation: orient || 'not reported',
      safe_area: 'top ' + prop('--safe-top') + ', bottom ' + prop('--safe-bottom') +
        ', left ' + prop('--safe-left') + ', right ' + prop('--safe-right'),
      root_text_size: cs ? cs.fontSize : 'unknown',
      body_text_size: bodyCs ? bodyCs.fontSize : 'unknown',
      bottom_bar_height: nav ? Math.round(nav.getBoundingClientRect().height) + 'px' : 'none',
      page_scrolls_sideways:
        (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
          ? 'YES — something is too wide' : 'no'
    };
  }

  function displayInfoText() {
    var info = displayInfo();
    var pad = 0;
    Object.keys(info).forEach(function (k) { pad = Math.max(pad, k.length); });
    return Object.keys(info).map(function (k) {
      return (k.replace(/_/g, ' ') + ':').padEnd(pad + 2) + info[k];
    }).join('\n');
  }

  /* THE BOTTOM BAR IS MEASURED, NOT ASSUMED (5.0H.58, Phase 5).

     `--nav-height` was the constant 56px, and body's bottom padding came from
     it. The moment the tab labels wrap — which is exactly what large text
     makes them do — the bar is taller than 56px and the last card on the page
     sits underneath it. Measured after every paint and on every resize, so the
     number is true rather than nominal. */
  function measureChrome() {
    var nav = el('tabs');
    if (!nav || nav.hidden) return;
    var h = Math.ceil(nav.getBoundingClientRect().height);
    if (h > 0) {
      document.documentElement.style.setProperty('--nav-height', h + 'px');
    }
    /* THE SEND BAR FOLLOWS THE TAB BAR (Q3 S17): when large text or a rotation changes the tab bar's
       height, the sticky bar moves with it, so APPROVE & SEND and its FIX are never under the tabs. */
    var rb = el('reviewBar');
    if (rb && getComputedStyle(nav).position === 'fixed') rb.style.bottom = nav.offsetHeight + 'px';
    if (rb) measureSendBar();
  }

  /* PRICING A LONG DELIVERY (5.0H.58, Phase 6).

     Three answers, and the screen has to make the difference between them
     obvious, because they are not the same decision:

       SEND IT      the customer is asked, and nothing changes until they say
                    yes. This is the ordinary path and it leads.
       CHARGE A     Harlan knows something the arithmetic does not — they are
       DIFFERENT    on the way to somewhere else, it is a repeat customer, the
       FIGURE       road is better than Google thinks. It needs a reason.
       DO NOT       the drive is on HSF. Also needs a reason: a fee that was
       CHARGE       waived without one is a decision nobody can explain later.

     The working is shown in full, not summarised. A person deciding whether to
     ask a customer for forty dollars should be able to see the four lines of
     arithmetic that produced the forty. */
  /* The screen the price was fixed from is the one that refreshes (Q3 S2): from the day's send, the
     day is read again; from TODAY, TODAY. It used to repaint TODAY over the day. */
  function afterDistance() {
    if (state.screen === 'routes' || state.screen === 'saturday') { refreshDay('the price was recorded'); return; }
    renderToday();
  }
  function openDistanceSheet(orderId) {
    api('/operator/distance').then(function (d) {
      var row = (d.orders || []).filter(function (o) { return o.order_id === orderId; })[0];
      if (!row) { toast('That order is no longer waiting on a price.'); afterDistance(); return; }

      var working = (row.working || []).map(function (w) {
        return '<li>' + esc(w) + '</li>'; }).join('');

      /* THE FEE IS SAID AS THE FEE (PL-3). Before the wood has a price the fee was the only
         dollar figure here and read as the order total. It is labelled, and a total is shown only
         when the price is known; otherwise the sheet says there is none yet. */
      var feeBlock = row.fee_line
        ? '<div class="note-inline" data-fee-line><strong>' + esc(row.fee_line) + '</strong>' +
            (row.total_line ? '<br><span data-total-line>' + esc(row.total_line) + '</span>' : '') +
          '</div>'
        : '';
      var body =
        '<p class="lead">' + esc(row.customer_name || 'This customer') + '</p>' +
        '<p class="sub">' + esc(row.area || '') + '</p>' +
        feeBlock +
        '<p><strong>' + esc(row.why || '') + '</strong></p>' +
        (row.subtotal_note
          ? '<div class="note-inline"><strong>' + esc(row.subtotal_note) + '</strong></div>' : '') +
        (working ? '<details class="daydetail"><summary>HOW THAT FIGURE IS WORKED OUT</summary>' +
          '<ul class="list small">' + working + '</ul></details>' : '') +
        (row.last_name_needed && row.proposed_fee_cents !== null && row.proposed_fee_cents !== undefined
          ? '<div class="note note--warn"><strong>' + esc(row.last_name_words || lastNameNeededWords()) +
            '</strong><p class="sub">Add their last name to the order, then the message is ready.</p></div>'
          : '') +
        (row.customer_message
          ? '<label class="field"><span>The message to send them</span>' +
              '<textarea id="dq_msg" rows="4">' + esc(row.customer_message) + '</textarea>' +
            '</label>' +
            '<button type="button" class="btn btn--dark btn--big" data-act="distance-copy">' +
              'COPY THIS MESSAGE</button>'
          : (row.last_name_needed && row.proposed_fee_cents !== null && row.proposed_fee_cents !== undefined ? ''
            : (row.proposed_fee_cents !== null && row.proposed_fee_cents !== undefined && row.price_known === false
              ? '<div class="note note--warn"><strong>The order price is not set yet.</strong>' +
                '<p class="sub">Set the price on the order. The message, with the order total, is ready after that.</p></div>'
              : '<div class="note note--warn"><strong>No automatic price for this one.</strong>' +
                '<p class="sub">Quote it yourself, or tell them HSF does not deliver that far.</p></div>'))) +
        '<hr>' +
        '<p class="sub">When you have an answer, record it here. Nothing changes until you do.</p>' +
        selectHtml('dq_answer', 'What happened', 'ACCEPTED', [
          { value: 'ACCEPTED', label: row.proposed_fee_words
            ? 'Yes: long-distance fee ' + row.proposed_fee_words
            : 'Yes: charge the long-distance fee' },
          { value: 'EDITED', label: 'Charge a different long-distance fee' },
          { value: 'WAIVED', label: 'Do not charge for the drive' }
        ]) +
        fieldHtml('dq_fee', 'The long-distance fee to charge, in dollars (only if different)', '',
          { inputmode: 'decimal', placeholder: 'e.g. 30' }) +
        fieldHtml('dq_note', 'Why (needed unless they simply said yes)', '',
          { textarea: true, rows: 2 });

      openSheet({
        title: 'Long-distance price',
        subtitle: row.road_minutes ? row.road_minutes + ' minutes each way' : 'Outside the normal area',
        body: body, okLabel: 'RECORD THIS', focus: '#dq_answer',
        onSave: function () {
          var answer = val('dq_answer') || 'ACCEPTED';
          var payload = { order_id: orderId, answer: answer, note: val('dq_note') || null };
          if (answer === 'EDITED') {
            var dollarsTyped = val('dq_fee');
            if (!dollarsTyped) {
              return Promise.reject(new Error('Say what you are charging.'));
            }
            payload.fee_cents = Math.round(Number(dollarsTyped.replace(/[^0-9.]/g, '')) * 100);
          }
          return api('/operator/distance', { method: 'POST', body: payload })
            .then(function (res) {
              toast(res.state === 'FEE_WAIVED'
                ? 'Recorded: LONG-DISTANCE FEE waived'
                : 'Recorded: LONG-DISTANCE FEE ' + res.fee_display);
              afterDistance();
            });
        }
      });
    }).catch(function (err) { toast('Could not open that: ' + err.message); });
  }

  /* ------------------------------------------------------------------ LONG-DISTANCE FEE TEXTS
   *
   * delivery-fee-economics-1 (owner 2026-10-08). Delivery is included through 45 minutes. Past that the
   * fee is the policy's figure, and Lyle is not asked to price anything: he is told to TEXT the
   * customer, and then to say what the customer answered. Nothing here sends a message. COPY puts the
   * words on the clipboard; OPEN MESSAGES opens a draft addressed to the customer that a person reads
   * and sends; I SENT IT records that it happened. "Different fee" is a quiet link that needs a reason. */
  var feeSheet = { row: null, text: '', over: null };

  function feeRowsOf(kind) {
    /* A fee text folded into an unsent confirmation is the confirmation to send, not a second thing (owner 2026-10-12). */
    return (state.feeRows || []).filter(function (r) { return r.phase === kind && !(kind === 'TEXT' && r.confirmation_unsent); });
  }
  function loadFeeChips() {
    return api('/operator/distance').then(function (d) {
      state.feeRows = d.orders || [];
      paintFeeChips();
      if (state.orderFeeView) paintOrders();
    }).catch(function () { /* the chips stay as they were */ });
  }
  function feeChipsHtml() {
    var nText = feeRowsOf('TEXT').length, nWait = feeRowsOf('WAITING').length;
    function chip(kind, label, n, cls) {
      return '<button type="button" class="feechip ' + (n ? cls : '') +
        (state.orderFeeView === kind ? ' feechip--open' : '') + '" data-act="fee-chip" data-id="' + kind +
        '" data-count="' + n + '" aria-pressed="' + (state.orderFeeView === kind ? 'true' : 'false') + '">' +
        label + ' (' + n + ')</button>';
    }
    return chip('TEXT', 'FEE TEXTS TO SEND', nText, 'feechip--hot') +
      chip('WAITING', 'WAITING FOR AN ANSWER', nWait, 'feechip--wait');
  }
  function paintFeeChips() {
    var box = el('feeChips');
    if (box) box.innerHTML = feeChipsHtml();
  }
  /* The rows under a chip: one tap opens the same sheet the TODAY card opens. */
  function feeRowsHtml(kind) {
    var rows = feeRowsOf(kind);
    if (!rows.length) {
      return '<p class="empty">' + (kind === 'TEXT' ? 'No fee texts to send.' : 'Nobody is being waited on.') + '</p>';
    }
    return rows.map(function (r) {
      var fee = r.fee_quote ? r.fee_quote.quoted_fee_cents : r.recommended_fee_cents;
      var dollars = fee === null || fee === undefined ? '' : '$' + (fee % 100 === 0 ? (fee / 100) : (fee / 100).toFixed(2));
      return '<button type="button" class="feerow" data-act="fee-text-open" data-id="' + esc(r.order_id) + '">' +
        '<strong>' + (kind === 'TEXT' ? 'Text ' + esc(r.name_short) + ' the long-distance fee' + (dollars ? ': ' + dollars : '')
                                      : 'Waiting on ' + esc(r.first_name) + ' about the ' + dollars + ' fee') + '</strong>' +
        '<span>' + esc(r.road_minutes) + ' min one way' + (r.expected_trips > 1 ? ' \u00b7 ' + r.expected_trips + ' trips' : '') + '</span>' +
        '</button>';
    }).join('');
  }

  function feeCurrentText() {
    var box = el('fee_msg');
    return box ? box.value : feeSheet.text;
  }
  /* The NO_PACKAGE card's text, from the TODAY response that is on screen. Copy first, so if Messages
     drops the body the words are one paste away (the same rule as every other text card). Sends nothing. */
  function noPackageSend(orderId, openMessages) {
    var needs = (state.todayData && state.todayData.needs_you) || [];
    var nx = needs.filter(function (n) { return n.obligation_type === 'NO_PACKAGE' && n.entity_id === orderId; })[0];
    if (!nx || !nx.body_text) { toast('That text is not ready. Open the order.'); return; }
    if (!openMessages) { copyText(nx.body_text, 'Copied. Send it to them yourself.'); return; }
    var href = feeSmsHref({ phone: nx.phone }, nx.body_text);
    if (!href) { copyText(nx.body_text, 'No usable number on this order. Copied instead.'); return; }
    try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(nx.body_text); } catch (e) { /* the draft carries it */ }
    try { window.location.href = href; } catch (e2) { toast('Could not open Messages. The text is copied.'); }
  }
  function feeCopy() {
    var text = feeCurrentText();
    if (!text) return;
    copyText(text, 'Copied. Send it to them yourself.');
  }
  function feeSms() {
    var row = feeSheet.row, text = feeCurrentText();
    if (!row || !text) return;
    if (!phoneWords(row.phone)) { copyText(text, 'No usable number on this order. Copied instead.'); return; }
    textInGoogleVoice(text, row.phone, row.customer_name || row.name_short || row.first_name || null);
  }

  function recordFeeOutcome(orderId, outcome) {
    return api('/operator/delivery-fee', { method: 'POST', body: { action: 'OUTCOME', order_id: orderId, outcome: outcome } })
      .then(function (res) {
        toast(res && res.unchanged ? 'Already recorded.'
          : outcome === 'ACCEPTED' ? 'Recorded: they said yes. The fee is on the order.'
          : outcome === 'NO_RESPONSE' ? 'Recorded: no answer.' : 'Recorded.');
        closeSheet();
        loadFeeChips();
        if (state.screen === 'today') renderToday(); else if (state.screen === 'orders') paintOrders();
      }).catch(function (err) { toast('Could not record that: ' + err.message); });
  }

  function openFeeTextSheet(orderId) {
    return api('/operator/distance').then(function (d) {
      state.feeRows = d.orders || [];
      var row = (d.orders || []).filter(function (o) { return o.order_id === orderId; })[0];
      if (!row || row.settled) { toast('That order is no longer waiting on a fee.'); renderToday(); return; }
      /* THE CONFIRMATION IS THE FEE TEXT while it is unsent (owner 2026-10-12): one thing to send, and it opens here. */
      if (row.confirmation_unsent) { openAck(orderId); return; }
      feeSheet = { row: row, text: row.fee_text || '', over: null };
      var fee = row.fee_quote ? row.fee_quote.quoted_fee_cents : row.recommended_fee_cents;
      var feeLine = fee === null || fee === undefined ? '' :
        '<div class="note-inline" data-fee-line><strong>Long-distance fee: ' + esc(feeWordsClient(fee)) +
        (row.subtotal_cents !== null && row.price_known ? ' (total ' + esc(feeWordsClient(row.subtotal_cents + fee)) + ')' : '') +
        '</strong><br><span>' + esc(row.road_minutes) + ' min one way' +
        (row.expected_trips > 1 ? ' \u00b7 ' + row.expected_trips + ' trips' : '') +
        (row.custom_quote_allowed ? ' \u00b7 custom quote allowed' : '') + '</span></div>';
      var waiting = row.phase === 'WAITING';
      var textBlock = row.fee_text
        ? '<label class="field"><span>The text to send ' + esc(row.first_name) + '</span>' +
            '<textarea id="fee_msg" rows="6">' + esc(row.fee_text) + '</textarea></label>' +
          '<div class="feetools">' +
            '<button type="button" class="btn btn--dark" data-act="fee-copy">COPY</button>' +
            (row.phone ? '<button type="button" class="btn btn--dark" data-act="fee-sms">OPEN GOOGLE VOICE</button>' : '') +
          '</div>'
        : '<div class="note note--warn"><strong>' + esc(row.last_name_words || lastNameNeededWords()) + '</strong>' +
          '<p class="sub">Add their name to the order, then the text is ready.</p></div>';
      var outcomes = waiting
        ? '<hr><p class="sub">What did ' + esc(row.first_name) + ' say?</p><div class="rowcard-actions">' +
            ['ACCEPTED|SAID YES|btn--primary', 'DECLINED_FEE|SAID NO: THE FEE|btn--quiet btn--sm',
             'DECLINED_TOTAL|SAID NO: THE TOTAL|btn--quiet btn--sm', 'DECLINED_OTHER|SAID NO: OTHER|btn--quiet btn--sm',
             'NO_RESPONSE|NO ANSWER|btn--quiet btn--sm'].map(function (x) {
              var p = x.split('|');
              return '<button type="button" class="btn ' + p[2] + '" data-act="fee-outcome" data-id="' +
                esc(orderId) + '" data-outcome="' + p[0] + '">' + p[1] + '</button>';
            }).join('') + '</div>'
        : '';
      var quiet = waiting ? '' :
        '<div class="feetools" style="margin-top:12px">' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="fee-different" data-id="' + esc(orderId) + '">Different fee (Bray)</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="fee-old-sheet" data-id="' + esc(orderId) + '">Waive or other options (Bray)</button>' +
        '</div>';
      var working = (row.working || []).map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('');
      var body = '<p class="lead">' + esc(row.customer_name || 'This customer') + '</p>' +
        '<p class="sub">' + esc(row.area || '') + '</p>' + feeLine + textBlock + outcomes +
        (row.estimated_cost_cents ? '<p class="sub">Estimated driver time for the extra minutes: ' +
          esc(feeWordsClient(row.estimated_cost_cents)) + ' (an estimate).</p>' : '') +
        (working ? '<details class="daydetail"><summary>HOW THAT FIGURE IS WORKED OUT</summary><ul class="list small">' + working + '</ul></details>' : '') +
        quiet;
      openSheet({
        title: waiting ? 'Waiting on ' + row.first_name : 'Text ' + row.first_name,
        subtitle: row.road_minutes ? row.road_minutes + ' minutes each way' : 'Outside the normal area',
        body: body, okLabel: waiting ? null : 'I SENT IT', focus: '#fee_msg', staticActions: waiting,
        cancelLabel: waiting ? 'Close' : 'Cancel',
        onSave: function () {
          if (!feeSheet.row.fee_text && !feeSheet.over) return Promise.reject(new Error('Add their name to the order first.'));
          var payload = { action: 'SENT', order_id: orderId };
          if (feeSheet.over) {
            payload.fee_cents = feeSheet.over.fee_cents; payload.trips = feeSheet.over.trips; payload.reason = feeSheet.over.reason;
          }
          return api('/operator/delivery-fee', { method: 'POST', body: payload }).then(function (res) {
            toast('Recorded: ' + feeWordsClient(res.quoted_fee_cents) + ' fee text sent');
            loadFeeChips();
            if (state.screen === 'today') renderToday();
          });
        }
      });
    }).catch(function (err) { toast('Could not open that: ' + err.message); });
  }
  function feeWordsClient(cents) {
    var c = Math.round(Number(cents) || 0);
    return '$' + (c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2));
  }

  /* A DIFFERENT FEE IS BRAY'S DECISION AND NEEDS A REASON. It drafts the text for the new figure,
     records nothing until I SENT IT, and then records the override with the reason. */
  function openFeeDifferentSheet(orderId) {
    var row = feeSheet.row;
    if (!row || row.order_id !== orderId) return;
    closeSheet();
    openSheet({
      title: 'Different fee', subtitle: 'The policy says ' + feeWordsClient(row.recommended_fee_cents),
      body: '<p class="sub">Only when the policy figure is wrong for this order. A reason is required and is kept with the quote.</p>' +
        fieldHtml('fee_other', 'The long-distance fee, in dollars', '', { inputmode: 'decimal', placeholder: 'e.g. 30' }) +
        fieldHtml('fee_trips', 'Trips (leave as it is unless the load really is different)', String(row.expected_trips || 1), { inputmode: 'numeric' }) +
        fieldHtml('fee_reason', 'Why', '', { textarea: true, rows: 2 }),
      okLabel: 'USE THIS FEE', focus: '#fee_other',
      onSave: function () {
        var typed = val('fee_other'), reason = val('fee_reason');
        var trips = Math.round(Number(val('fee_trips')) || row.expected_trips || 1);
        var payload = { action: 'DRAFT', order_id: orderId, reason: reason, trips: trips };
        if (typed) payload.fee_cents = Math.round(Number(String(typed).replace(/[^0-9.]/g, '')) * 100);
        return api('/operator/delivery-fee', { method: 'POST', body: payload }).then(function (res) {
          row.fee_text = res.fee_text; row.recommended_fee_cents_shown = res.fee_cents;
          row.fee_quote = null; row.phase = 'TEXT';
          row.expected_trips = res.expected_trips;
          setTimeout(function () { openFeeTextSheetWith(row, { fee_cents: res.fee_cents, trips: res.expected_trips, reason: reason }); }, 0);
        });
      }
    });
  }
  function openFeeTextSheetWith(row, over) {
    /* The same sheet, with the new figure's words and the override waiting to be recorded on I SENT IT. */
    var d = state.feeRows || [];
    var keep = d.filter(function (o) { return o.order_id === row.order_id; })[0];
    if (keep) { keep.fee_text = row.fee_text; keep.recommended_fee_cents = over.fee_cents; keep.expected_trips = over.trips; }
    openFeeTextSheet(row.order_id).then(function () {
      feeSheet.over = over;
      var box = el('fee_msg'); if (box) box.value = row.fee_text || '';
    });
  }

  /* ------------------------------------------------------------------ THE WAITING BOX, AND MOVE TO A DAY
   *
   * Operator 5.0H.120.7 (owner 2026-10-12). ONE list, for Bray and Lyle alike, of the customers HSF is waiting on: a fee answer, a new
   * day, a time window, an address check. It lives on TODAY's "N more things" page and as a filter on Customer messages (no new tab).
   * Each row says who, what, and when the text went out, and offers FOLLOW UP only when it is time (about two days after the text,
   * sooner when the day is close, never more than one nudge per 48 hours, and CALL THEM after two). The server decides all of it
   * (functions/_lib/customer-waits.mjs); this only draws it. HSF sends nothing: a person sends from Google Voice and says I SENT IT.
   *
   * MOVE TO A DAY is an action on an order: pick a day, the text is drafted ("Would Sunday, October 18 work for your delivery? If so,
   * what's the earliest and latest time that works for you?"), the two-step Google Voice sheet opens, I SENT IT records it and the order
   * goes in the box as "waiting on a new day". The answer (YES / another day / NO) is recorded from the row. */
  var waitBox = null, waitLoadedAt = 0, ndSheet = null;
  var WAIT_ANSWER_LABEL = { FEE: 'THEY ANSWERED', NEW_DAY: 'THEY ANSWERED', TIME_WINDOW: 'ENTER THEIR WINDOW', ADDRESS: 'CHECK THE ADDRESS' };
  function waitRow(orderId) {
    return ((waitBox && waitBox.rows) || []).filter(function (r) { return r.order_id === orderId; })[0] || null;
  }
  function waitRowHtml(r) {
    var fu = r.follow_up || {};
    var primary;
    if (fu.state === 'DUE') {
      primary = fu.blocked_reason
        ? '<button type="button" class="btn btn--primary btn--sm" data-act="order-edit" data-id="' + esc(r.order_id) + '">' +
          (fu.blocked_reason === 'PHONE NEEDED' ? 'ADD THE PHONE' : 'ADD THE NAME') + '</button>'
        : '<button type="button" class="btn btn--primary btn--sm" data-act="wait-follow" data-id="' + esc(r.order_id) + '">FOLLOW UP</button>';
    } else if (fu.state === 'CALL_THEM') {
      var digits = String(r.phone || '').replace(/[^0-9+]/g, '');
      primary = digits
        ? '<a class="btn btn--primary btn--sm" data-wait-call href="tel:' + esc(digits) + '">CALL THEM</a>'
        : '<span class="pill pill--bad">CALL THEM</span>';
    } else {
      primary = '<button type="button" class="btn btn--primary btn--sm" data-act="wait-answer" data-id="' + esc(r.order_id) + '">' +
        esc(WAIT_ANSWER_LABEL[r.kind] || 'THEY ANSWERED') + '</button>';
    }
    var secondAnswer = (fu.state === 'DUE' || fu.state === 'CALL_THEM')
      ? '<button type="button" class="btn btn--quiet btn--sm" data-act="wait-answer" data-id="' + esc(r.order_id) + '">' + esc(WAIT_ANSWER_LABEL[r.kind] || 'THEY ANSWERED') + '</button>' : '';
    var resolves = (r.kinds || []).map(function (k) {
      return '<button type="button" class="btn btn--quiet btn--sm" data-act="wait-resolve" data-id="' + esc(r.order_id) + '" data-kind="' + esc(k) + '">' +
        'THEY ANSWERED ANOTHER WAY' + ((r.kinds || []).length > 1 ? ': ' + esc(String(k).replace(/_/g, ' ').toLowerCase()) : '') + '</button>';
    }).join('');
    return '<div class="rowcard wait-row" data-wait="' + esc(r.order_id) + '" data-wait-kind="' + esc(r.kind) + '" data-follow-up="' + esc(fu.state || '') + '">' +
      '<p class="rowcard-title"><strong>' + esc(r.display_name) + '</strong> ' +
        (fu.state === 'DUE' ? '<span class="pill pill--warn">FOLLOW-UP DUE</span>' : '') +
        (fu.state === 'CALL_THEM' ? '<span class="pill pill--bad">CALL THEM</span>' : '') + '</p>' +
      '<p class="rowcard-meta wait-what">Waiting on: ' + esc(r.what) + ' · sent ' + esc(r.asked_ago) +
        (r.asked_by ? ' by ' + esc(msgqWho(r.asked_by)) : '') + '</p>' +
      (fu.words ? '<p class="rowcard-meta wait-fu">' + esc(fu.words) + '</p>' : '') +
      '<div class="rowcard-actions">' + primary +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="wait-more" data-id="' + esc(r.order_id) + '" aria-expanded="false">MORE</button>' +
      '</div>' +
      '<div class="wait-more" hidden><div class="rowcard-actions">' + secondAnswer +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="newday-open" data-id="' + esc(r.order_id) + '">MOVE TO A DAY</button>' +
        resolves +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="order-edit" data-id="' + esc(r.order_id) + '">OPEN THE ORDER</button>' +
      '</div></div>' +
    '</div>';
  }
  function waitSectionHtml(box, always) {
    var rows = (box && box.rows) || [];
    if (!rows.length && !always) return '';
    return '<section class="card card--waiting" id="waitCard" data-wait-count="' + rows.length + '">' +
      '<h2>Waiting on customers · ' + rows.length + '</h2>' +
      '<p class="sub">Bray and Lyle both see this. A follow-up shows only when it is time: about two days after the text, sooner when the day is close. HSF sends nothing.</p>' +
      (rows.length ? rows.map(waitRowHtml).join('') : '<p class="empty">Nobody. Every question has an answer.</p>') +
      '</section>';
  }
  function paintWaiting() {
    var h = el('waitingBody');
    if (h) h.innerHTML = waitSectionHtml(waitBox, false);
    var list = el('msgqList');
    if (list && state.screen === 'messages' && state.msgFilter === 'WAITING') list.innerHTML = waitSectionHtml(waitBox, true);
    var chip = el('msgqWaitChip');
    if (chip) chip.textContent = 'WAITING ON CUSTOMERS' + (waitBox ? ' · ' + waitBox.rows.length : '');
    var line = el('todayMore');
    if (line && waitBox && waitBox.rows.length) {
      var lbl = line.querySelector('.today-more-label');
      if (lbl && lbl.getAttribute('data-count') !== 'x' && /^Recent changes/.test(lbl.textContent)) {
        lbl.textContent = 'Recent changes, the day’s status and ' + waitBox.rows.length + ' waiting on customers';
      }
    }
  }
  function loadWaiting(force) {
    if (!force && waitBox && Date.now() - waitLoadedAt < 20000) { paintWaiting(); return Promise.resolve(waitBox); }
    return api('/operator/waiting').then(function (box) {
      waitBox = box; waitLoadedAt = Date.now(); paintWaiting(); return box;
    }).catch(function () { return waitBox; });
  }
  function reloadWaiting() { waitLoadedAt = 0; return loadWaiting(true); }

  /* FOLLOW UP: short, thanks at the start, the one question again. The two-step Google Voice sheet, then I SENT IT. */
  function openFollowUpSheet(orderId) {
    var r = waitRow(orderId);
    if (!r || !r.follow_up || !r.follow_up.draft) { toast('There is no follow-up due for that one.'); return; }
    openSheet({
      title: 'Follow up with ' + r.display_name, subtitle: 'Waiting on: ' + r.what + ' · sent ' + r.asked_ago,
      body: '<p class="note-inline">' + (r.follow_up.nudges_sent ? 'This is follow-up number ' + (r.follow_up.nudges_sent + 1) + ' of 2. After it, call them.' : 'The first follow-up. One more is allowed, two days after it.') + '</p>' +
        '<label class="field"><span>The text to send</span><textarea id="wait_msg" rows="6">' + esc(r.follow_up.draft) + '</textarea></label>' +
        '<div class="feetools">' +
          '<button type="button" class="btn btn--dark" data-act="wait-copy">COPY</button>' +
          (r.phone ? '<button type="button" class="btn btn--dark" data-act="wait-gv" data-id="' + esc(orderId) + '">OPEN GOOGLE VOICE</button>' : '') +
        '</div><p class="sub">HSF does not send this. Send it yourself, then tap I SENT IT.</p>',
      okLabel: 'I SENT IT', focus: '#wait_msg',
      onSave: function () {
        return api('/operator/waiting', { method: 'POST', body: { action: 'NUDGED', order_id: orderId, kind: r.kind, body_text: val('wait_msg'),
          idempotency_key: 'wait-' + orderId + '-' + r.kind + '-' + ((r.follow_up.nudges_sent || 0) + 1) } }).then(function () {
          toast('Recorded: follow-up sent'); return reloadWaiting();
        });
      }
    });
  }

  /* MOVE TO A DAY: pick the day; the draft follows; Google Voice; I SENT IT. */
  function openMoveDaySheet(orderId, presetDate) {
    return api('/operator/orders/' + orderId).then(function (d) {
      var o = d.order;
      ndSheet = { orderId: orderId, phone: o.phone, name: o.customer_name, text: '', date: presetDate || '' };
      var today = HSFBusinessDate.today();
      openSheet({
        title: 'Move to a day', subtitle: (o.customer_name || 'This order') + ' · now ' + (o.planned_date || o.requested_date || 'no day'),
        body: '<p class="sub">Pick the day. The text asks whether it works and for the earliest and latest time. Nothing moves until they answer.</p>' +
          fieldHtml('nd_date', 'The day', presetDate || '', { type: 'date' }) +
          '<p class="note-inline" id="nd_why" hidden></p>' +
          '<div id="nd_draft" hidden>' +
            '<label class="field"><span>The text to send</span><textarea id="nd_msg" rows="7"></textarea></label>' +
            '<div class="feetools">' +
              '<button type="button" class="btn btn--dark" data-act="newday-copy">COPY</button>' +
              (o.phone ? '<button type="button" class="btn btn--dark" data-act="newday-gv">OPEN GOOGLE VOICE</button>' : '') +
            '</div><p class="sub">HSF does not send this. Send it yourself, then tap I SENT IT.</p>' +
          '</div>',
        okLabel: 'I SENT IT', focus: '#nd_date',
        onSave: function () {
          var date = val('nd_date'), text = val('nd_msg');
          if (!date || !text) return Promise.reject(new Error('Pick a day first, so there is a text to send.'));
          return api('/operator/new-day', { method: 'POST', body: { action: 'SENT', order_id: orderId, date: date, body_text: text,
            idempotency_key: 'nd-' + orderId + '-' + date } }).then(function (res) {
            toast(res.already ? 'Already recorded' : 'Recorded. They are in the waiting box.');
            return reloadWaiting().then(function () { if (state.screen === 'today') renderToday({ quiet: true }); });
          });
        }
      });
      var dateEl = el('nd_date');
      if (dateEl) {
        dateEl.min = today;
        var draft = function () {
          var date = dateEl.value;
          if (!date) return;
          api('/operator/new-day?order_id=' + encodeURIComponent(orderId) + '&date=' + encodeURIComponent(date)).then(function (g) {
            var why = el('nd_why'), box = el('nd_draft');
            if (!why || !box) return;
            if (g.text) { why.hidden = true; box.hidden = false; el('nd_msg').value = g.text; ndSheet.text = g.text; ndSheet.date = date; }
            else { box.hidden = true; why.hidden = false; why.textContent = g.blocked_reason === 'CUSTOMER NAME REQUIRED' ? lastNameNeededWords() : (g.blocked_reason || 'No text for that day.'); }
          }).catch(function (e) { toast('Could not draft that: ' + e.message); });
        };
        dateEl.addEventListener('change', draft); dateEl.addEventListener('input', draft);
        if (presetDate) draft();
      }
    }).catch(function (err) { toast('Could not open that order: ' + err.message); });
  }

  /* THE ANSWER to a move-to-a-day text. */
  function openNewDayAnswerSheet(orderId) {
    var r = waitRow(orderId);
    var day = r && r.proposed_date;
    var dayWords = day ? shortDay(day) : 'that day';
    openSheet({
      title: 'What did ' + (r ? r.display_name : 'they') + ' say?', subtitle: 'Asked whether ' + dayWords + ' works',
      body: '<div class="rowcard-actions"><button type="button" class="btn btn--primary" data-act="newday-yes" data-id="' + esc(orderId) + '">YES, ' + esc(dayWords.toUpperCase()) + ' WORKS</button></div>' +
        '<p class="sub">If they gave a time, enter it. Leave it blank if they did not; the order then waits on a time window.</p>' +
        timeWindowHtml('nd_from', 'nd_to', '') +
        '<hr><p class="sub">They gave another day:</p>' + fieldHtml('nd_other', 'The day they gave', '', { type: 'date' }) +
        '<div class="rowcard-actions"><button type="button" class="btn btn--quiet" data-act="newday-other" data-id="' + esc(orderId) + '">MOVE TO THAT DAY</button>' +
        '<button type="button" class="btn btn--quiet" data-act="newday-no" data-id="' + esc(orderId) + '">NO, IT DOES NOT WORK</button></div>',
      okLabel: null, staticActions: true, cancelLabel: 'Close'
    });
  }
  function newDayAnswer(orderId, answer) {
    var body = { action: 'ANSWER', order_id: orderId, answer: answer };
    if (answer === 'YES') { var w = timeWindowValue('nd_from', 'nd_to', null); if (w) body.window = w; }
    if (answer === 'OTHER_DAY') { body.date = val('nd_other'); if (!body.date) { toast('Type the day they gave.'); return; } }
    return api('/operator/new-day', { method: 'POST', body: body }).then(function (res) {
      closeSheet(); toast(res.says || 'Recorded');
      return reloadWaiting().then(function () { if (state.screen === 'today') renderToday({ quiet: true }); });
    }).catch(function (e) { toast('Not recorded: ' + e.message); });
  }

  /* A TIME WINDOW answer: enter it on the order (the existing field), or say any time works. */
  function openWindowSheet(orderId) {
    var r = waitRow(orderId);
    openSheet({
      title: 'Their time window', subtitle: r ? r.display_name : '',
      body: '<p class="sub">What earliest and latest time did they say? It goes on the order, and a time here is a promise the route has to keep.</p>' +
        timeWindowHtml('tw_from', 'tw_to', '') +
        '<div class="rowcard-actions"><button type="button" class="btn btn--quiet btn--sm" data-act="wait-flexible" data-id="' + esc(orderId) + '">ANY TIME WORKS (NO WINDOW)</button></div>',
      okLabel: 'SAVE THE WINDOW', focus: '#tw_from',
      onSave: function () {
        var text = timeWindowValue('tw_from', 'tw_to', null);
        if (!text) return Promise.reject(new Error('Enter the earliest and latest time, or tap ANY TIME WORKS.'));
        return api('/operator/orders/' + orderId, { method: 'PATCH', body: { time_window: text, time_commitment: text } }).then(function () {
          toast('Window saved'); return reloadWaiting().then(function () { if (state.screen === 'today') renderToday({ quiet: true }); });
        });
      }
    });
  }
  function waitResolve(orderId, kind, note) {
    return api('/operator/waiting', { method: 'POST', body: { action: 'RESOLVE', order_id: orderId, kind: kind, note: note || '' } }).then(function () {
      closeSheet(); toast('Recorded: no longer waiting'); return reloadWaiting().then(function () { if (state.screen === 'today') renderToday({ quiet: true }); });
    }).catch(function (e) { toast('Not recorded: ' + e.message); });
  }

  function waitAction(act, t) {
    var id = t.getAttribute('data-id');
    if (act === 'wait-more') {
      var row = t.closest('.wait-row'), more = row && row.querySelector('.wait-more');
      if (more) { more.hidden = !more.hidden; t.setAttribute('aria-expanded', more.hidden ? 'false' : 'true'); t.textContent = more.hidden ? 'MORE' : 'LESS'; }
      return true;
    }
    if (act === 'wait-filter') { openMessages('WAITING'); return true; }
    if (act === 'wait-follow') { openFollowUpSheet(id); return true; }
    if (act === 'wait-copy') { var m = el('wait_msg'); if (m) copyRaw(m.value).then(function (ok) { toast(ok ? 'Copied' : 'Could not copy'); }); return true; }
    if (act === 'wait-gv') {
      var r = waitRow(id), box = el('wait_msg');
      if (r && box) textInGoogleVoice(box.value, r.phone, r.customer_name || r.display_name);
      return true;
    }
    if (act === 'wait-answer') {
      var wr = waitRow(id);
      if (!wr) { toast('That one is no longer waiting.'); reloadWaiting(); return true; }
      if (wr.kind === 'FEE') openFeeTextSheet(id);
      else if (wr.kind === 'NEW_DAY') openNewDayAnswerSheet(id);
      else if (wr.kind === 'TIME_WINDOW') openWindowSheet(id);
      else openOrderSheet(id);
      return true;
    }
    if (act === 'wait-resolve') { waitResolve(id, t.getAttribute('data-kind'), 'Answered another way (phone or in person)'); return true; }
    if (act === 'wait-flexible') { waitResolve(id, 'TIME_WINDOW', 'They said any time works'); return true; }
    if (act === 'newday-open') { openMoveDaySheet(id); return true; }
    if (act === 'newday-copy') { var nm = el('nd_msg'); if (nm) copyRaw(nm.value).then(function (ok) { toast(ok ? 'Copied' : 'Could not copy'); }); return true; }
    if (act === 'newday-gv') { var nb = el('nd_msg'); if (nb && ndSheet) textInGoogleVoice(nb.value, ndSheet.phone, ndSheet.name); return true; }
    if (act === 'newday-yes') { newDayAnswer(id, 'YES'); return true; }
    if (act === 'newday-other') { newDayAnswer(id, 'OTHER_DAY'); return true; }
    if (act === 'newday-no') { newDayAnswer(id, 'NO'); return true; }
    return false;
  }

  /* ------------------------------------------------------------------ THE DAY CLOSE-OUT
   *
   * The owner paid his drivers out of a chat and said that is how the app should do it (2026-10-12): "Here's how much cash we got,
   * here's when they started, here's when they ended... Here are the reviews that we got. It should just be really that easy."
   *
   * ONE SCREEN PER DELIVERY DAY, ONE THING AT A TIME: CUSTOMERS, CASH, DRIVERS, REVIEWS, CLOSE. It replaces the day-after review
   * sheet (the long list of everything, with CONFIRM SETTLEMENT) and the "pay texts to copy" sheet. The server decides every figure
   * (functions/_lib/day-closeout.mjs); this only draws it and sends what a person says. Nothing is sent to a driver by HSF: the
   * text is copied, and PAID is Bray saying he sent the Venmo. */
  var CO_STEPS = [['customers', 'CUSTOMERS'], ['cash', 'CASH'], ['drivers', 'DRIVERS'], ['reviews', 'REVIEWS'], ['close', 'CLOSE']];
  var coState = { date: null, data: null, step: 'customers', include: undefined, pasted: null, busy: false };
  function coMoney(c) { return '$' + (Math.abs(Number(c || 0)) / 100).toFixed(2); }
  function coWhole(c) { var v = Math.abs(Number(c || 0)); return '$' + (v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2)); }
  function coCents(raw) {
    var t = String(raw || '').replace(/[$,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    return Math.round(Number(t) * 100);
  }
  function coStepHasProblem(d, step) {
    return (d.checks || []).some(function (c) { return c.blocking && c.step === step; });
  }
  function coTrack(d) {
    return '<nav class="co-track" aria-label="Close-out steps">' + CO_STEPS.map(function (s) {
      var bad = s[0] !== 'close' && coStepHasProblem(d, s[0]);
      return '<button type="button" class="co-dot' + (coState.step === s[0] ? ' is-now' : '') + (bad ? ' is-bad' : '') + '" data-act="co-step" data-step="' + s[0] + '"' +
        (coState.step === s[0] ? ' aria-current="step"' : '') + '>' + s[1] + (bad ? ' <span class="co-bang" aria-label="needs you">!</span>' : '') + '</button>';
    }).join('') + '</nav>';
  }
  function coNext(step) {
    var i = 0; CO_STEPS.forEach(function (s, k) { if (s[0] === step) i = k; });
    var prev = CO_STEPS[i - 1], next = CO_STEPS[i + 1];
    return '<div class="co-nav">' +
      (prev ? '<button type="button" class="btn btn--quiet" data-act="co-step" data-step="' + prev[0] + '">BACK</button>' : '') +
      (next ? '<button type="button" class="btn btn--primary" data-act="co-step" data-step="' + next[0] + '">NEXT: ' + next[1] + '</button>' : '') + '</div>';
  }

  function coCustomersHtml(d) {
    var c = d.customers;
    var rows = (c.rows || []).map(function (r) {
      var how = (r.how || []).map(function (h) { return esc(h.words) + (h.cents ? ' ' + coWhole(h.cents) : ''); }).join(' + ') || 'not paid';
      var state = r.state === 'NOT_CHECKED' ? ' <strong class="err">not checked</strong>'
        : r.state === 'NOT_PAID' ? ' <strong class="err">not paid</strong>' : r.state === 'PART_PAID' ? ' <strong class="err">part paid</strong>'
        : r.state === 'WRITTEN_OFF' ? ' <strong>written off</strong>' : '';
      return '<li class="co-cust" data-order="' + esc(r.order_id) + '">' +
        '<strong>' + esc(r.name) + '</strong> <span class="sub">' + esc(r.order) + ' · ' + esc(r.driver_first) + '</span>' +
        '<div class="co-line">due ' + coWhole(r.due_cents) + ' · paid ' + (r.state === 'NOT_CHECKED' ? coWhole(r.reported_cents) : coWhole(r.received_cents)) + ' by ' + how + state + '</div>' +
        (r.tip_cents ? '<div class="co-line">tip ' + coWhole(r.tip_cents) + ' <span class="sub">(his, not revenue)</span></div>' : '') +
        (r.cash_holder ? '<div class="co-line">cash with <strong>' + esc(r.cash_holder) + '</strong></div>' : '') +
        (r.state === 'NOT_CHECKED' ? '<div class="rowcard-actions"><button type="button" class="btn btn--sm" data-act="co-verify" data-stop="' + esc(r.route_stop_id) +
          '" data-cents="' + esc(r.reported_cents) + '">I SEE ' + coWhole(r.reported_cents) + ' IN THE ACCOUNT</button></div>' : '') +
        '</li>';
    }).join('');
    var owing = (c.owing || []).map(function (o) { return '<p class="note-inline">' + esc(o.name) + ' still owes ' + coMoney(o.cents) + '. The day can close with it.</p>'; }).join('');
    return '<ul class="co-list">' + (rows || '<li class="empty">No deliveries on this day.</li>') + '</ul>' + owing +
      '<dl class="co-totals">' +
        '<dt>Revenue</dt><dd>' + coMoney(c.revenue_cents) + '</dd>' +
        '<dt>Tips <span class="sub">(not revenue)</span></dt><dd>' + coMoney(c.tips_cents) + '</dd>' +
        '<dt>Cash with Lyle</dt><dd>' + coMoney(c.cash_with_lyle_cents) + '</dd>' +
      '</dl>' + coNext('customers');
  }

  function coCashHtml(d) {
    var cards = (d.cash.drivers || []).map(function (c) {
      var status = c.state === 'CONFIRMED' ? '<p class="co-ok">✓ ' + coMoney(c.handed_cents) + ' handed to Lyle</p>'
        : c.state === 'MISMATCH' ? '<p class="err"><strong>' + coMoney(c.handed_cents) + ' handed over, ' + coMoney(c.expected_back_cents) + ' expected: ' +
            (c.short_cents ? coMoney(c.short_cents) + ' short' : coMoney(c.over_cents) + ' over') + '</strong></p>'
        : c.state === 'NONE' ? '<p class="sub">No cash this day.</p>' : '<p class="err"><strong>Not confirmed yet</strong></p>';
      var actions = c.state === 'NONE' ? '' : (c.state === 'WAITING'
        ? '<button type="button" class="btn btn--primary" data-act="co-handover" data-driver="' + esc(c.driver_id) + '">CONFIRM ' + coWhole(c.expected_back_cents) + '</button>' : '') +
        '<details class="co-edit"><summary class="btn btn--quiet btn--sm">' + (c.state === 'WAITING' ? 'DIFFERENT AMOUNT' : 'CHANGE THE AMOUNT') + '</summary>' +
          fieldHtml('co_cash_' + c.driver_id, 'Cash he handed over ($)', c.handed_cents === null ? '' : (c.handed_cents / 100).toFixed(2), { inputmode: 'decimal' }) +
          '<button type="button" class="btn" data-act="co-handover-diff" data-driver="' + esc(c.driver_id) + '">SAVE</button></details>';
      return '<section class="card co-card" data-driver="' + esc(c.driver_id) + '"><h3>' + esc(c.first_name) + '</h3>' +
        '<dl class="co-totals"><dt>Cash collected at the door</dt><dd>' + coMoney(c.collected_cents) + '</dd>' +
        '<dt>Cash tips he kept</dt><dd>' + coMoney(c.tips_cash_kept_cents) + '</dd>' +
        '<dt>Handed to Lyle</dt><dd>' + (c.handed_cents === null ? 'not yet' : coMoney(c.handed_cents)) + '</dd></dl>' +
        status + '<div class="rowcard-actions">' + actions + '</div></section>';
    }).join('');
    return (cards || '<p class="empty">No drivers on this day.</p>') + coNext('cash');
  }

  function coDriverHtml(d, x) {
    var inc = (x.also_owed || []).map(function (a) {
      return '<label class="co-also"><input type="checkbox" data-act="co-include" data-date="' + esc(a.date) + '"' + (a.included ? ' checked' : '') + '> ' +
        esc(a.weekday) + ' ' + esc(a.short_date) + ': ' + esc(a.hours_words) + ' = ' + coMoney(a.labor_cents) + ', send in the same text</label>';
    }).join('');
    var startRow = x.has_route
      ? '<div class="co-row"><span>Told</span><strong>' + esc(x.start_clock || 'unknown') + '</strong><span class="sub">' + esc(x.start_words || '') + '</span>' +
        '<details class="co-edit"><summary class="btn btn--quiet btn--sm">EDIT</summary>' + fieldHtml('co_told_' + x.driver_id, 'Barn time he was told', x.start_clock || '', { placeholder: '7:00 AM' }) +
        '<button type="button" class="btn" data-act="co-told" data-driver="' + esc(x.driver_id) + '">SAVE</button></details></div>' : '';
    var endRow = x.has_route
      ? '<div class="co-row"><span>Ended</span><strong>' + esc(x.end_confirmed ? x.official_end_clock : (x.proposed_end_clock || 'no end time')) + '</strong>' +
        (x.end_confirmed ? '<span class="co-ok">✓ confirmed</span>' : '<span class="sub">' + esc(x.proposed_words ? 'proposed from ' + x.proposed_words : 'nobody finished the day') + '</span>') +
        (x.locked ? '' : (x.end_confirmed ? '' : (x.proposed_end_at ? '<button type="button" class="btn btn--sm btn--primary" data-act="co-end-confirm" data-driver="' + esc(x.driver_id) + '">CONFIRM</button>' : '')) +
          '<details class="co-edit"><summary class="btn btn--quiet btn--sm">CHANGE</summary>' + fieldHtml('co_end_' + x.driver_id, 'When he really finished', x.end_clock || '', { placeholder: '2:44 PM' }) +
          '<button type="button" class="btn" data-act="co-end-change" data-driver="' + esc(x.driver_id) + '">SAVE</button></details>') + '</div>' : '';
    var hours = x.minutes === null ? '<div class="co-row err"><strong>Hours not known yet</strong>' +
        (x.has_route ? deadBtn('ENTER HOURS INSTEAD', 'dm-hours', { driver: x.driver_id, date: d.date }, true) : '') + '</div>'
      : '<div class="co-row"><span>Hours</span><strong>' + esc(x.hours_words) + ' × ' + coWhole(d.rate_cents) + '/hr = ' + coMoney(x.labor_cents) + '</strong>' +
        (x.hours_kind === 'TYPED' ? '<span class="sub">hours you typed</span>' : '') + '</div>' +
        (x.typed_differs ? '<p class="note-inline">You typed ' + esc(x.hours_words) + ', and the times say ' + Math.floor(x.times_minutes / 60) + 'h ' + (x.times_minutes % 60) + 'm. The hours you typed are used. ' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="co-use-times" data-driver="' + esc(x.driver_id) + '">USE THE TIMES</button></p>' : '');
    var rev = (x.review_items || []).map(function (r) { return '<li>' + esc(r.customer_name) + (r.counts ? ' ' + coWhole(r.cents) : ' <span class="sub">paid with another pay</span>') + (r.late ? ' <span class="sub">(delivered ' + esc(r.route_date) + ')</span>' : '') + '</li>'; }).join('');
    var ref = (x.referral_items || []).map(function (r) {
      return '<li>' + esc(r.customer_name) + ' ' + coWhole(r.cents) + (r.counts ? '' : ' <span class="sub">' + (r.pre_rule ? 'before 10/11, not paid' : 'in another pay') + '</span>') +
        (r.can_toggle ? ' <button type="button" class="btn btn--quiet btn--sm" data-act="co-referral" data-order="' + esc(r.order_id) + '" data-on="' + (r.granted ? '0' : '1') + '">' +
          (r.granted ? 'TAKE BACK' : 'PAY THIS REFERRAL') + '</button>' : '') + '</li>';
    }).join('');
    var tips = (x.tips_recorded_cents || x.tip_hsf_holds_cents)
      ? '<div class="co-row"><span>Tips</span><strong>HSF owes ' + coWhole(x.tip_owed_cents) + '</strong><span class="sub">' +
        (x.tips_kept_cents ? 'he kept ' + coWhole(x.tips_kept_cents) + ' in cash (not owed)' : 'all of it came to HSF') + (x.tip_paid_cents ? ', ' + coWhole(x.tip_paid_cents) + ' already sent' : '') + '</span></div>' : '';
    var paid = x.paid_state === 'PAID' && !x.tip_owed_cents
      ? '<p class="co-ok">✓ PAID' + (x.paid_method ? ' by ' + esc(String(x.paid_method).toLowerCase()) : '') + (x.paid_at ? ' on ' + esc(x.paid_at) : '') + '</p>'
      : '<button type="button" class="btn btn--primary btn--big" data-act="co-paid" data-driver="' + esc(x.driver_id) + '"' +
        ((x.has_route && !x.end_confirmed && !x.locked) || x.minutes === null && !x.referral_cents && !x.review_cents ? ' disabled' : '') + '>PAID</button>' +
        '<p class="sub">Tap PAID after you send the Venmo.</p>';
    return '<section class="card co-card" data-driver="' + esc(x.driver_id) + '"><h3>' + esc(x.first_name) + '</h3>' + startRow + endRow + hours +
      (x.review_cents || rev ? '<div class="co-row"><span>Review incentive</span><strong>' + coMoney(x.review_cents) + '</strong></div><ul class="co-sub">' + rev + '</ul>' : '') +
      (ref ? '<div class="co-row"><span>Referral bonus</span><strong>' + coMoney(x.referral_cents) + '</strong></div><ul class="co-sub">' + ref + '</ul>' : '') +
      tips + inc +
      '<p class="co-total">TOTAL TO SEND <strong>' + coMoney(x.to_send_cents) + '</strong></p>' +
      (x.text ? '<textarea class="co-text" id="co_text_' + esc(x.driver_id) + '" rows="5" readonly>' + esc(x.text) + '</textarea>' +
        '<button type="button" class="btn" data-act="co-copy" data-driver="' + esc(x.driver_id) + '">COPY THE TEXT</button>' : '') +
      '<div class="rowcard-actions">' + paid + '</div></section>';
  }
  function coDriversHtml(d) {
    return ((d.drivers || []).map(function (x) { return coDriverHtml(d, x); }).join('') || '<p class="empty">No drivers on this day.</p>') + coNext('drivers');
  }

  function coReviewsHtml(d) {
    var r = d.reviews;
    var last = coState.pasted;
    var said = last ? '<p class="note-inline" data-pasted="1">Read ' + last.found + ': ' + last.confident + ' matched, ' + last.possible + ' need a tap, ' + last.unmatched +
      ' could not be matched' + (last.known ? ', ' + last.known + ' you already had' : '') + (last.bonuses ? '. ' + last.bonuses + ' new $5 ' + (last.bonuses === 1 ? 'bonus' : 'bonuses') : '') + '.</p>' : '';
    var counts = (r.for_day || []).map(function (x) {
      return '<li>' + esc(x.customer_name) + ' <span class="sub">' + esc(x.driver_first) + '</span> ' + (x.counts ? coWhole(x.cents) : 'paid with another pay') + '</li>'; }).join('');
    var open = (r.open || []).map(function (o) {
      var stars = o.rating === null ? 'no star count' : o.rating + (o.rating === 1 ? ' star' : ' stars');
      var opts = (o.choices || []).map(function (c) { return '<option value="' + esc(c.route_stop_id) + '">' + esc(c.customer_name) + ' (' + esc(c.route_date) + ', ' + esc(c.driver_name || '') + ')</option>'; }).join('');
      return '<li class="co-rev" data-match="' + esc(o.match_id) + '"><strong>' + esc(o.reviewer_name) + '</strong> <span class="sub">' + stars + ' · ' + esc(o.date_words || o.date || '') + (o.deferred ? ' · later' : '') + '</span>' +
        (o.kind === 'POSSIBLE' && o.candidate
          ? '<p class="co-line">Looks like <strong>' + esc(o.candidate.customer_name) + '</strong> (' + esc(o.candidate.route_date) + ').</p>' +
            '<div class="rowcard-actions"><button type="button" class="btn btn--primary btn--sm" data-act="co-review-confirm" data-match="' + esc(o.match_id) + '">YES, THAT IS HER OR HIM</button></div>' : '') +
        '<label class="field"><span>Which customer?</span><select id="co_pick_' + esc(o.match_id) + '"><option value="">Pick a customer</option>' + opts + '</select></label>' +
        '<div class="rowcard-actions"><button type="button" class="btn btn--sm" data-act="co-review-pick" data-match="' + esc(o.match_id) + '">MATCH</button>' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="co-review-later" data-match="' + esc(o.match_id) + '">REVIEW LATER</button>' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="co-review-reject" data-match="' + esc(o.match_id) + '">NOT A CUSTOMER</button></div></li>';
    }).join('');
    return '<label class="field"><span>Paste Google’s review list</span><textarea id="co_paste" rows="5" placeholder="Paste the reviews here"></textarea></label>' +
      '<button type="button" class="btn btn--primary" data-act="co-paste">READ THE REVIEWS</button>' + said +
      '<h3 class="h">Reviews that count for this day</h3><ul class="co-list">' + (counts || '<li class="empty">None yet.</li>') + '</ul>' +
      (open ? '<h3 class="h">Couldn’t match, review later</h3><ul class="co-list" data-unmatched="1">' + open + '</ul>' : '') + coNext('reviews');
  }

  function coCloseHtml(d) {
    var s = d.summary;
    var bad = (d.checks || []).filter(function (c) { return c.blocking; });
    var notes = (d.checks || []).filter(function (c) { return !c.blocking; });
    /* EVERY LINE NAMES WHAT TO DO AND HAS THE BUTTON FOR IT where that screen exists (operator-dead-ends): the cash and the hours are
       steps here, a delivery nobody recorded is its order, and the amounts nobody recorded are on MONEY. */
    var checkButtons = function (c) {
      var b = '';
      if (c.order_id) b += deadBtn('OPEN THE ORDER', 'order-edit', { id: c.order_id }, true);
      if ((c.kind === 'HOURS_UNKNOWN' || c.kind === 'MISSING_END') && c.driver_id) b += deadBtn('ENTER HOURS INSTEAD', 'dm-hours', { driver: c.driver_id, date: d.date }, true);
      if (c.kind === 'CASH_AMOUNT_NOT_RECORDED') b += deadBtn('OPEN MONEY AT THE CASH', 'go-money', { focus: 'cash', date: d.date }, true);
      else if (c.kind === 'AMOUNT_NOT_RECORDED') b += deadBtn('OPEN THE MONEY SCREEN', 'go-money', { date: d.date }, true);
      if (c.step && !c.order_id && c.kind !== 'CASH_AMOUNT_NOT_RECORDED' && c.kind !== 'AMOUNT_NOT_RECORDED') b += deadBtn('GO THERE', 'co-step', { step: c.step }, true);
      return b ? '<div class="rowcard-actions">' + b + '</div>' : '';
    };
    var checks = bad.map(function (c) {
      return '<div class="note note--warn" data-check="' + esc(c.kind) + '"><strong>' + esc(c.text) + '</strong>' + checkButtons(c) + '</div>';
    }).join('') + notes.map(function (c) {
      return '<p class="note-inline" data-check="' + esc(c.kind) + '">' + esc(c.text) + '</p>' + (c.order_id ? checkButtons(c) : '');
    }).join('');
    var lines = (d.closed ? [{ text: d.closed_expense_line, short_date: d.short_date }] : (d.expense_lines || [])).filter(function (e) { return e.text; });
    return (d.closed ? '<div class="note note--ok"><strong>This day is closed out.</strong></div>' : '') + checks +
      '<dl class="co-totals">' +
        '<dt>Revenue</dt><dd>' + coMoney(s.revenue_cents) + '</dd>' +
        '<dt>Tips <span class="sub">(not revenue)</span></dt><dd>' + coMoney(s.tips_cents) + '</dd>' +
        '<dt>Cash with Lyle</dt><dd>' + coMoney(s.cash_with_lyle_cents) + '</dd>' +
        '<dt>Driver labor</dt><dd>' + coMoney(s.labor_cents) + '</dd>' +
        '<dt>Review incentives</dt><dd>' + coMoney(s.review_cents) + '</dd>' +
        '<dt>Referral bonuses</dt><dd>' + coMoney(s.referral_cents) + '</dd>' +
      '</dl>' +
      '<h3 class="h">The expense line' + (lines.length === 1 ? '' : 's') + '</h3>' +
      lines.map(function (e, i) { return '<p class="co-expense" data-line="' + i + '">' + esc(e.text) + '</p>'; }).join('') +
      (lines.length ? '<button type="button" class="btn" data-act="co-copy-lines">COPY THE LINE' + (lines.length === 1 ? '' : 'S') + '</button>' : '') +
      (d.closed ? '' : '<div class="rowcard-actions"><button type="button" class="btn btn--primary btn--big" data-act="co-close"' + (d.can_close ? '' : ' disabled') + '>CLOSE OUT DAY</button></div>') +
      '<div class="co-nav"><button type="button" class="btn btn--quiet" data-act="co-step" data-step="reviews">BACK</button></div>';
  }

  function coPaint() {
    var d = coState.data, body = el('sheetBody');
    if (!d || !body) return;
    var inner = coState.step === 'cash' ? coCashHtml(d) : coState.step === 'drivers' ? coDriversHtml(d)
      : coState.step === 'reviews' ? coReviewsHtml(d) : coState.step === 'close' ? coCloseHtml(d) : coCustomersHtml(d);
    var keep = (document.getElementById('co_paste') || {}).value;
    body.innerHTML = coTrack(d) + '<div class="co-step" data-step="' + coState.step + '">' + inner + '</div>';
    var ta = document.getElementById('co_paste'); if (ta && keep) ta.value = keep;
    var sheet = body.closest ? body.closest('.sheet') : null;
    if (sheet && sheet.scrollTo) sheet.scrollTo(0, 0);
  }
  function coLoad() {
    var q = '/operator/day-closeout?date=' + encodeURIComponent(coState.date) + (coState.include !== undefined ? '&include=' + encodeURIComponent(coState.include.join(',')) : '');
    return api(q).then(function (r) { coState.data = r.closeout; coPaint(); });
  }
  /* One call for everything a person says here: send it, keep the fresh day the server answers with, repaint. */
  function coSay(body, doneWords) {
    if (coState.busy) return Promise.resolve();
    coState.busy = true;
    body.date = coState.date;
    if (coState.include !== undefined) body.include = coState.include;
    return api('/operator/day-closeout', { method: 'POST', body: body }).then(function (r) {
      coState.busy = false;
      if (r.closeout) coState.data = r.closeout;
      if (r.pasted) coState.pasted = r.pasted;
      coPaint();
      if (doneWords) toast(typeof doneWords === 'function' ? doneWords(r) : doneWords);
      return r;
    }).catch(function (err) { coState.busy = false; toast((err && err.message) || 'That did not save.'); });
  }

  function dayCloseoutSheet(date, step) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { toast('Pick a day first.'); return; }
    coState = { date: date, data: null, step: step || 'customers', include: undefined, pasted: null, busy: false };
    openSheet({ title: satDateWordsMixed(date), subtitle: 'Close out the day', okLabel: null, cancelLabel: 'CLOSE', staticActions: true,
      body: '<p class="sub">Loading the day…</p>' });
    coLoad().catch(function (err) { toast('Could not open the close-out: ' + err.message); });
  }
  function satDateWordsMixed(iso) {
    var dt = new Date(iso + 'T12:00:00');
    if (isNaN(dt)) return iso;
    return dt.toLocaleDateString(undefined, { weekday: 'long', month: 'numeric', day: 'numeric' });
  }

  function coAct(act, t) {
    var driver = t.getAttribute('data-driver');
    if (act === 'co-step') { coState.step = t.getAttribute('data-step'); coPaint(); return true; }
    if (act === 'co-verify') {
      return api('/operator/money', { method: 'POST', body: { route_stop_id: t.getAttribute('data-stop'), action: 'ELECTRONIC_VERIFIED', amount_cents: Number(t.getAttribute('data-cents')) } })
        .then(function () { toast('Recorded.'); return coLoad(); }).catch(function (e) { toast('Not recorded: ' + e.message); }), true;
    }
    if (act === 'co-handover') { coSay({ action: 'handover', driver_id: driver, write_key: 'hov-' + driver + '-' + Date.now().toString(36) }, 'Recorded. Lyle has the cash.'); return true; }
    if (act === 'co-handover-diff') {
      var c = coCents(val('co_cash_' + driver));
      if (c === null) { toast('Type the amount like 300 or 295.50.'); return true; }
      coSay({ action: 'handover', driver_id: driver, amount_cents: c }, function (r) {
        return r && r.handover && r.handover.matches ? 'Recorded. It matches.' : 'Recorded. It does not match what he collected.'; });
      return true;
    }
    if (act === 'co-told') { coSay({ action: 'told_start', driver_id: driver, clock: val('co_told_' + driver) }, 'Start time saved.'); return true; }
    if (act === 'co-end-confirm') { coSay({ action: 'end', driver_id: driver, mode: 'CONFIRM' }, 'End time confirmed.'); return true; }
    if (act === 'co-end-change') {
      var clock = val('co_end_' + driver);
      if (!clock) { toast('Type the time he finished, like 2:44 PM.'); return true; }
      coSay({ action: 'end', driver_id: driver, mode: 'CHANGE', clock: clock }, 'End time saved.'); return true;
    }
    if (act === 'co-use-times') { coSay({ action: 'use_times', driver_id: driver }, 'Using the times.'); return true; }
    if (act === 'co-referral') { coSay({ action: 'referral', order_id: t.getAttribute('data-order'), on: t.getAttribute('data-on') === '1' }, t.getAttribute('data-on') === '1' ? 'That referral will be paid.' : 'Taken back.'); return true; }
    if (act === 'co-include') {
      var dates = [];
      [].forEach.call(document.querySelectorAll('#sheetBody input[data-act="co-include"]'), function (b) { if (b.checked && dates.indexOf(b.getAttribute('data-date')) < 0) dates.push(b.getAttribute('data-date')); });
      coState.include = dates; coLoad(); return true;
    }
    if (act === 'co-copy') {
      var d0 = coState.data, x = (d0.drivers || []).filter(function (z) { return z.driver_id === driver; })[0];
      if (x && x.text) copyText(x.text, 'Copied. Paste it into the Venmo note or a message.');
      return true;
    }
    if (act === 'co-copy-lines') {
      var ls = coState.data.closed ? [coState.data.closed_expense_line] : (coState.data.expense_lines || []).map(function (e) { return e.text; });
      copyText(ls.filter(Boolean).join('\n'), 'Copied.'); return true;
    }
    if (act === 'co-paid') {
      var x2 = (coState.data.drivers || []).filter(function (z) { return z.driver_id === driver; })[0];
      if (!x2) return true;
      openConfirm({ title: 'Mark ' + x2.first_name + ' paid?', body: 'You sent ' + coMoney(x2.to_send_cents) + ' by Venmo. This records it with today’s date.', confirmLabel: 'YES, I SENT IT' },
        function () { return coSay({ action: 'pay', driver_id: driver, method: 'VENMO', write_key: 'pay-' + driver + '-' + coState.date + '-' + Date.now().toString(36) }, x2.first_name + ' is marked paid.'); });
      return true;
    }
    if (act === 'co-paste') {
      var text = val('co_paste');
      if (!text || text.length < 5) { toast('Paste Google’s review list first.'); return true; }
      coSay({ action: 'paste_reviews', text: text }, 'Read the reviews.'); return true;
    }
    if (act === 'co-review-confirm') { coSay({ action: 'review_confirm', match_id: t.getAttribute('data-match') }, 'Matched.'); return true; }
    if (act === 'co-review-pick') {
      var m = t.getAttribute('data-match'), stop = val('co_pick_' + m);
      if (!stop) { toast('Pick which customer it was.'); return true; }
      coSay({ action: 'review_pick', match_id: m, route_stop_id: stop }, 'Matched.'); return true;
    }
    if (act === 'co-review-later') { coSay({ action: 'review_later', match_id: t.getAttribute('data-match') }, 'It stays on the list.'); return true; }
    if (act === 'co-review-reject') { coSay({ action: 'review_reject', match_id: t.getAttribute('data-match') }, 'Closed. Not one of ours.'); return true; }
    if (act === 'co-close') {
      coSay({ action: 'close' }, function (r) { return 'Closed out. ' + (r.closed && r.closed.expense_line ? r.closed.expense_line : ''); })
        .then(function () { if (state.screen === 'today') renderToday({ quiet: true }); });
      return true;
    }
    return false;
  }

  /* LYLE'S CASH CARD: CONFIRM takes the amount the card names; DIFFERENT AMOUNT asks for the number. One tap, then the card is gone. */
  function cashHandoverConfirm(driverId, date, cents) {
    return api('/operator/day-closeout', { method: 'POST', body: { action: 'handover', date: date, driver_id: driverId, amount_cents: cents === undefined ? undefined : cents,
      write_key: 'hov-' + driverId + '-' + date + '-' + Date.now().toString(36) } }).then(function (r) {
        toast(r && r.handover && !r.handover.matches ? 'Recorded. It does not match what he collected, so Bray will see it.' : 'Recorded. Thank you.');
        if (state.screen === 'today') renderToday();
      }).catch(function (err) { toast('Could not record that: ' + err.message); });
  }
  function cashHandoverDifferent(driverId, date, first) {
    openSheet({ title: 'How much did ' + first + ' hand you?', subtitle: 'Cash only', okLabel: 'RECORD IT', focus: '#hov_amt',
      body: fieldHtml('hov_amt', 'Cash he handed you ($)', '', { inputmode: 'decimal' }),
      onSave: function () {
        var c = coCents(val('hov_amt'));
        if (c === null) return Promise.reject(new Error('Type the amount like 300 or 295.50.'));
        return cashHandoverConfirm(driverId, date, c);
      } });
  }

  function renderMoreSub(which) {
    var item = MORE_ITEMS.concat(ROUTE_TOOLS).filter(function (m) { return m.id === which; })[0];
    var head = moreHeader(item ? item.title : 'More');

    /* NOTIFICATIONS (5.0H.64).
     *
     * A day-after check-in is the one obligation that becomes due while nobody
     * is looking at a screen. Everything else Harlan finds because he opened the
     * app; this one he would find on Tuesday.
     *
     * THE PROMPT IS NEVER SHOWN ON PAGE LOAD. A browser only gives you one
     * chance at a permission prompt, and one that appears before the person
     * knows what it is for is refused and cannot be asked again. So it happens
     * on an explicit tap, after a sentence explaining what will arrive.
     *
     * AND EVERY UNSUPPORTED STATE IS EXPLAINED RATHER THAN HIDDEN — most of all
     * the iPhone one, where Safari delivers push only to a web app that has
     * been added to the Home Screen. A button that silently does nothing on the
     * owner's own phone is worse than a sentence saying why. */
    /* SATURDAY ON A PIECE OF PAPER (5.0H.78).
     *
     * The failure this is for: Cloudflare unreachable on a Saturday morning,
     * both apps dark, and the barn — which has no signal on its best day — is
     * where everybody is standing. Every fact needed to run the day exists only
     * somewhere nobody can reach.
     *
     * So this is the Friday-night printout. It is deliberately not clever; it
     * is the thing that works when the clever things do not.
     *
     * IT PRINTS FROM THE APPROVED ROUTES, never from the plan. The plan is what
     * HSF would do and it changes every time it is asked. On Saturday morning
     * the day that is happening is the day the drivers were sent.
     */
    if (which === 'packet') {
      el('main').innerHTML = head +
        '<section class="card">' +
          /* 5.0H.85: one line. The page itself shows what is on it. */
          '<p class="sub">The sent day on paper, for when the app is not there. Print it Friday night.</p>' +
          '<label class="fld"><span>Which day</span>' +
            '<input id="packetDate" type="date" value="' +
              esc(state.packetDate || nextSaturday()) + '"></label>' +
          '<button type="button" class="btn btn--primary btn--big" id="packetBuild" data-act="packet-load">' +
            'BUILD THE PAGE</button>' +
          '<div id="packetBody"></div>' +
        '</section>';
      return;
    }

    if (which === 'notifs') {
      /* WHY THIS SCREEN WAS REBUILT (P4, 2026-09-20), AND WHAT notify-lyle-1 ADDED.
       *
       * P4: it used to decide everything from `Notification.permission`, and said ON while production
       * held zero subscriptions. Permission is one of four links, each checked and each shown.
       *
       * notify-lyle-1 (owner: "The app has to have the ability to notify Lyle"): one button, TURN ON
       * NOTIFICATIONS, that does every link in one tap; the iPhone Home Screen step said as steps;
       * the state shown as ON or OFF (also in the header, so it is never three taps away); a test;
       * and, when HSF itself cannot send, the exact secret the owner must set — said here, on the
       * phone, rather than discovered when nothing arrives. Below it, the owner's rules: which kinds
       * buzz, who gets them, quiet hours. */
      var supported = ('Notification' in window) && ('serviceWorker' in navigator) &&
                      ('PushManager' in window);
      var perm = supported ? Notification.permission : 'unsupported';
      var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
                       window.navigator.standalone === true;
      var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

      el('main').innerHTML = head +
        '<section class="card">' +
          /* THE STATE AND THE ONE BUTTON FIRST (notify-lyle-1): on a phone they are on screen without
             scrolling; the explanation follows. */
          '<p class="sub"><strong>Buzz this phone when something cannot wait.</strong></p>' +
          '<div id="notifChain"><p class="sub">Checking this phone…</p></div>' +
          '<p class="sub" id="notifMsg" hidden></p>' +
          '<p class="sub">HSF buzzes only for what cannot wait: a driver who has not ' +
            'left or dropped out, a delivery about to miss its promise, a new plan that needs you, ' +
            'a customer complaint or low review, a long-distance fee that needs a text. Routine work waits ' +
            'on TODAY and never buzzes.</p>' +
          '<p class="sub"><strong>The notification says what happened and who it is about,</strong> ' +
            'like &ldquo;Silas hasn&rsquo;t left the barn&rdquo; with the one thing to do underneath. ' +
            'It names the driver or the customer by first name (or Mr. or Ms. and last name when HSF has ' +
            'that on file), and never a phone number, an address or an amount. Tap it and HSF opens ' +
            'right to the place to do it: that driver, that customer&rsquo;s text, that fee, that day. ' +
            'If somebody already handled it, you land there and a line says who and when.</p>' +
          '<p class="sub">Turning this off never hides the work. Everything that ' +
            'buzzes also stays on TODAY until it is done.</p>' +
        '</section>' +
        '<section class="card"><details class="det" id="notifRulesBox">' +
          '<summary>What buzzes, who gets it, quiet hours</summary>' +
          '<div id="notifRules"><p class="sub">Loading…</p></div>' +
        '</details></section>';

      var chainState = { supported: supported, perm: perm, sw: null, sub: null, server: null, sending: null };
      var renderChain = function () {
        var box = el('notifChain');
        if (!box) return;
        var row = function (label, okState, detail) {
          var mark = okState === true ? '✓' : (okState === false ? '✗' : '?');
          return '<li><strong>' + mark + ' ' + esc(label) + '</strong>' +
            (detail ? '<br><span class="sub">' + esc(detail) + '</span>' : '') + '</li>';
        };
        /* THE ONE THING ONLY THE OWNER CAN FIX, said exactly (notify-lyle-1). */
        var sending = chainState.sending;
        var keyNote = (sending && !sending.pages_signing_key)
          ? '<p class="note-inline note-inline--warn" id="notifKeyMissing"><strong>HSF cannot send ' +
              'notifications yet.</strong> The owner must set the signing key <code>HSF_VAPID_PRIVATE_KEY</code> ' +
              'on the Cloudflare Pages project, once. Until then everything still shows on TODAY; it just ' +
              'does not buzz.</p>'
          : '';
        if (!chainState.supported) {
          box.innerHTML = (isIOS
            ? '<p class="note-inline" id="notifInstall"><strong>On an iPhone, notifications work only from the ' +
                'Home Screen app (iOS 16.4 or later).</strong></p>' + installStepsHtml()
            : '<p class="note-inline">This browser cannot do notifications. ' +
                'Everything still works; you will find it all on TODAY.</p>') + keyNote;
          return;
        }
        if (isIOS && !standalone) {
          box.innerHTML = '<p class="note-inline" id="notifInstall"><strong>On an iPhone this only works from ' +
            'the Home Screen app.</strong> Do this once:</p>' + installStepsHtml() + keyNote;
          return;
        }
        var live = chainState.perm === 'granted' && !!chainState.sub &&
                   !!chainState.server && chainState.server.active_here > 0;
        setAlertsServerOk(live);
        var html = '';
        html += live
          ? '<p class="statusstrip statusstrip--ok" id="notifState" data-on="1">ON — ALERTS ARE SET UP ON THIS PHONE</p>'
          : '<p class="statusstrip" id="notifState" data-on="0">OFF — NOT SET UP ON THIS PHONE YET</p>';
        html += keyNote;
        if (chainState.perm !== 'denied') {
          html += '<button type="button" class="btn btn--primary btn--big" id="notifOn">' +
            (live ? 'CHECK IT AGAIN' : 'TURN ON NOTIFICATIONS') + '</button>';
        }
        if (live) {
          html += '<button type="button" class="btn btn--quiet" id="notifTest">SEND A TEST TO THIS PHONE</button>' +
                  '<button type="button" class="btn btn--quiet btn--sm" id="notifOff">Turn them off on this phone</button>';
        }
        html += '<ul class="list small">' +
          row('Phone allows notifications',
              chainState.perm === 'granted' ? true : (chainState.perm === 'denied' ? false : null),
              chainState.perm === 'denied'
                ? 'Blocked in the phone’s settings. iPhone: Settings → Apps → the HSF app.'
                : (chainState.perm === 'granted' ? null : 'Not asked yet.')) +
          row('HSF background service running', chainState.sw === null ? null : !!chainState.sw) +
          row('This phone has a subscription', chainState.sub === null ? null : !!chainState.sub,
              chainState.sub ? null : 'Nothing for a push to arrive on.') +
          /* The advice depends on whether an action is actually offered: when the phone has
             blocked notifications there is no button below, and telling somebody to press one is
             the kind of small lie that makes a screen untrustworthy. */
          row('HSF has it on record',
              chainState.server === null ? null : chainState.server.active_here > 0,
              chainState.server && chainState.server.active_here === 0
                ? (chainState.perm === 'denied'
                  ? 'Nothing is registered for this phone. Unblock notifications first.'
                  : 'The phone and HSF disagree — tap TURN ON NOTIFICATIONS above to fix it.')
                : null) +
          row('HSF can send', sending ? !!sending.pages_signing_key : null,
              sending && !sending.pages_signing_key ? 'Waiting on the owner to set the signing key (above).' : null) +
          '</ul>';
        box.innerHTML = html;
        wireNotifButtons();
        paintAlertsChip();
      };

      var refreshChain = function () {
        api('/operator/push-test').then(function (d) {
          chainState.server = (d && d.server) || null; chainState.sending = (d && d.sending) || null; renderChain();
        }).catch(function () { renderChain(); });
        if (!supported || (isIOS && !standalone)) { renderChain(); return; }
        chainState.perm = Notification.permission;
        navigator.serviceWorker.getRegistration('/operator/')
          .then(function (reg) {
            chainState.sw = !!(reg && (reg.active || reg.installing || reg.waiting));
            return reg ? reg.pushManager.getSubscription() : null;
          })
          .catch(function () { chainState.sw = false; return null; })
          .then(function (sub) { chainState.sub = sub || false; renderChain(); });
      };

      var wireNotifButtons = function () {
        var say = function (m) { var n = el('notifMsg'); if (n) { n.hidden = false; n.textContent = m; } };

        var onBtn = el('notifOn');
        if (onBtn) {
          onBtn.addEventListener('click', function () {
            onBtn.disabled = true; say('Setting this phone up…');
            /* EVERY LINK, IN ONE TAP. Re-registering the worker and re-subscribing is safe and
               idempotent, and it is what repairs a phone that has permission but no record. */
            navigator.serviceWorker.register('/operator/sw.js', { scope: '/operator/' })
              .then(function (reg) {
                return navigator.serviceWorker.ready.then(function () { return reg; });
              })
              .then(function (reg) {
                return Notification.requestPermission().then(function (p) {
                  if (p !== 'granted') { throw new Error('This phone is not allowing notifications.'); }
                  return reg.pushManager.getSubscription().then(function (existing) {
                    return existing || reg.pushManager.subscribe({
                      userVisibleOnly: true,
                      applicationServerKey: VAPID_PUBLIC_KEY_BYTES()
                    });
                  });
                });
              })
              .then(function (sub) {
                var j = sub.toJSON();
                /* NO CATEGORY LIST (notify-lyle-1): the owner's rules decide what this phone hears. */
                return api('/operator/push-subscription', { method: 'POST', body: {
                  endpoint: j.endpoint, keys: j.keys } });
              })
              .then(function () {
                setAlertsServerOk(true);
                say('Notifications are on for this phone. Send yourself a test to be sure.');
                refreshChain();
              })
              .catch(function (err) {
                onBtn.disabled = false;
                say(err && err.message ? err.message : 'Could not set this phone up.');
              });
          });
        }

        var testBtn = el('notifTest');
        if (testBtn) {
          testBtn.addEventListener('click', function () {
            testBtn.disabled = true; say('Sending…');
            api('/operator/push-test', { method: 'POST', body: {} })
              .then(function (d) {
                testBtn.disabled = false;
                /* THE PRECISE WORD. HSF knows the push service took it. It does not know the
                   phone showed it, and it does not say DELIVERED. */
                say((d && d.says) || 'Sent.');
              })
              .catch(function (err) {
                testBtn.disabled = false;
                say(err && err.message ? err.message : 'Could not send a test.');
                refreshChain();
              });
          });
        }

        var offBtn = el('notifOff');
        if (offBtn) {
          offBtn.addEventListener('click', function () {
            offBtn.disabled = true;
            navigator.serviceWorker.ready.then(function (reg) {
              return reg.pushManager.getSubscription();
            }).then(function (sub) {
              if (!sub) return null;
              var ep = sub.endpoint;
              return sub.unsubscribe().then(function () {
                return api('/operator/push-subscription?endpoint=' + encodeURIComponent(ep),
                  { method: 'DELETE' });
              });
            }).then(function () { setAlertsServerOk(false); say('Off for this phone.'); refreshChain(); })
              .catch(function () { offBtn.disabled = false; say('Could not turn them off.'); });
          });
        }
      };

      /* THE OWNER'S RULES (notify-rules.mjs), one row per kind. */
      var paintRules = function (d) {
        var box = el('notifRules');
        if (!box || !d) return;
        var whoWords = { OWNER: 'Whoever the card is for', OPERATOR: 'Lyle', BRAY: 'Bray', BOTH: 'Lyle and Bray' };
        var q = (d.rules && d.rules.quiet) || {};
        box.innerHTML =
          '<p class="sub">Each kind goes to whoever it lands on in TODAY unless you choose otherwise. Only ' +
            'Lyle and Bray can ever be notified — never a customer or a driver.</p>' +
          '<ul class="list small notif-kinds">' + (d.kinds || []).map(function (k) {
            return '<li class="notif-kind" data-cat="' + esc(k.category) + '">' +
              '<label class="chk"><input type="checkbox" data-nk="on"' + (k.on ? ' checked' : '') + '> ' +
                '<strong>' + esc(k.label) + '</strong></label>' +
              '<span class="sub">Lands on ' + esc(k.card_owner_name) + '’s TODAY. Says: “' + esc(k.says) + '”</span>' +
              '<label class="fld fld--inline"><span>Send to</span><select data-nk="to">' +
                (d.to_choices || []).map(function (c) {
                  return '<option value="' + esc(c) + '"' + (c === k.to ? ' selected' : '') + '>' +
                    esc(c === 'OWNER' ? whoWords.OWNER + ' (' + k.card_owner_name + ')' : whoWords[c]) + '</option>';
                }).join('') + '</select></label>' +
              '<label class="chk"><input type="checkbox" data-nk="through_quiet"' + (k.through_quiet ? ' checked' : '') +
                '> Even in quiet hours</label>' +
            '</li>';
          }).join('') + '</ul>' +
          '<h3>Quiet hours</h3>' +
          '<label class="chk"><input type="checkbox" id="nqOn"' + (q.on ? ' checked' : '') + '> Hold ordinary alerts ' +
            'overnight and send them when quiet hours end, if the card is still open</label>' +
          '<div class="row2"><label class="fld"><span>From</span><input type="time" id="nqStart" value="' + esc(q.start || '21:00') + '"></label>' +
          '<label class="fld"><span>Until</span><input type="time" id="nqEnd" value="' + esc(q.end || '07:00') + '"></label></div>' +
          (d.quiet_now ? '<p class="sub" id="nqNow">Quiet hours are on now.</p>' : '') +
          '<button type="button" class="btn" id="notifRulesSave">SAVE THESE RULES</button>' +
          '<p class="sub" id="notifRulesMsg" hidden></p>';
        var save = el('notifRulesSave');
        if (save) save.addEventListener('click', function () {
          var kinds = {};
          Array.prototype.forEach.call(document.querySelectorAll('#notifRules .notif-kind'), function (li) {
            kinds[li.getAttribute('data-cat')] = {
              on: !!li.querySelector('[data-nk="on"]').checked,
              to: li.querySelector('[data-nk="to"]').value,
              through_quiet: !!li.querySelector('[data-nk="through_quiet"]').checked
            };
          });
          var body = { kinds: kinds, quiet: { on: !!el('nqOn').checked, start: el('nqStart').value, end: el('nqEnd').value } };
          save.disabled = true;
          api('/operator/notify-rules', { method: 'POST', body: body }).then(function (r) {
            paintRules(r);
            var m = el('notifRulesMsg'); if (m) { m.hidden = false; m.textContent = 'Saved.'; }
          }).catch(function (err) {
            save.disabled = false;
            var m = el('notifRulesMsg'); if (m) { m.hidden = false; m.textContent = err && err.message ? err.message : 'Could not save.'; }
          });
        });
      };
      api('/operator/notify-rules').then(paintRules).catch(function (err) {
        var box = el('notifRules'); if (box) box.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      });

      refreshChain();
      return;
    }

    if (which === 'display') {
      el('main').innerHTML = head +
        '<section class="card">' +
          '<p class="sub">What this phone is actually doing with the screen. Nothing here ' +
            'is about the business, and none of it leaves the phone unless you send it. ' +
            'It exists so a screen that looks wrong can be described exactly, instead of ' +
            'somebody being asked to make their text smaller.</p>' +
          '<pre class="displayinfo" id="displayInfo"></pre>' +
          '<button type="button" class="btn btn--primary btn--big" data-act="copy-display">' +
            'COPY DISPLAY INFO</button>' +
        '</section>';
      var box = el('displayInfo');
      if (box) box.textContent = displayInfoText();
      return;
    }
    if (which === 'learn') {
      el('main').innerHTML = head + '<div id="learnBody"><p class="empty">Loading…</p></div>';
      return loadLearn();
    }
    if (which === 'drivers') {
      el('main').innerHTML = head + '<section class="card"><div id="rosterBody"><p class="empty">Loading…</p></div></section>';
      return loadRoster();
    }
    if (which === 'preferred') {
      el('main').innerHTML = head +
        '<section class="card"><p class="muted">These are the drivers asked first. ' +
          'Analytics can suggest a change; only you make one.</p>' +
          '<div id="prefBody"><p class="empty">Loading…</p></div></section>';
      return loadPreferred();
    }
    if (which === 'standards') {
      el('main').innerHTML = head +
        '<section class="card"><p class="muted">Change a count or a price and every dependent number ' +
          'follows: Senior, custom pricing, Better Value, dumped totals, recheck tolerance, and every new ' +
          'route snapshot. Routes already approved keep the revision they were approved under.</p>' +
          '<div id="stdBody"><p class="empty">Loading…</p></div></section>';
      return loadStandards();
    }
    if (which === 'demand') {
      el('main').innerHTML = head +
        '<div id="demandBody"><p class="empty">Loading…</p></div>';
      return loadDemand();
    }
    if (which === 'avail') {
      el('main').innerHTML = head + '<section class="card"><div id="availBody"><p class="empty">Loading…</p></div></section>';
      return loadAvailability();
    }
    if (which === 'reviews') {
      el('main').innerHTML = head + '<section class="card"><div id="revBody"><p class="empty">Loading…</p></div></section>';
      return loadReviews();
    }
    if (which === 'photos') {
      el('main').innerHTML = head + '<section class="card"><div id="photoBody"><p class="empty">Loading…</p></div></section>';
      return loadPhotos();
    }
    if (which === 'databackup') {
      el('main').innerHTML = head + '<div id="backupBody"><section class="card">' +
        '<p class="empty">Checking…</p></section></div>';
      return loadBackup();
    }
    if (which === 'learning') {
      el('main').innerHTML = head + '<div id="learnBody"><section class="card">' +
        '<p class="empty">Looking at what real Saturdays measured…</p></section></div>';
      return loadLearning();
    }
    if (which === 'problems') return renderProblems(head);
    if (which === 'manualday') {
      var mdAsk = state.manualDayAsk || null;
      state.manualDayAsk = null;
      state.manualDayMark = mdAsk ? mdAsk.orders : null;
      el('main').innerHTML = head +
        '<section class="card">' +
          '<p class="sub">For a Saturday that ran on the Google Sheet and text ' +
            'messages because the app was not available. This records what ' +
            'happened — it does not invent times, routes or positions nobody ' +
            'measured.</p>' +
          '<label class="field"><span>Which day</span>' +
            '<input id="md_date" type="date" value="' + esc((mdAsk && mdAsk.date) || state.routeDate || todayIso()) + '"></label>' +
          '<button type="button" class="btn btn--primary" data-act="md-load">SHOW THAT DAY</button>' +
        '</section>' +
        '<div id="mdBody"></div>';
      /* Sent here by a card for one day: that day is already showing (HISTORICAL_CLOSEOUT_NEEDED). */
      if (mdAsk) loadManualDay();
      return;
    }
    if (which === 'health') {
      el('main').innerHTML = head +
        '<section class="card"><div id="healthBody"><p class="empty">Checking…</p></div></section>';
      return loadHealth();
    }
    if (which === 'sources') {
      el('main').innerHTML = head + '<section class="card"><div id="srcBody"><p class="empty">Loading…</p></div></section>';
      return loadSources();
    }
    if (which === 'data') {
      el('main').innerHTML = head + '<section class="card"><div id="expBody"><p class="empty">Loading…</p></div></section>';
      return loadExport();
    }
    if (which === 'devices') {
      el('main').innerHTML = head +
        '<section class="card">' +
          '<p class="sub">Signed in as <strong>' + esc(IDENTITY_NAME[state.identity] || state.identity) + '</strong>. ' +
            'Phone storage: <strong>' + (state.storagePersistent ? 'PERSISTENT' : 'NORMAL') + '</strong>.</p>' +
          (isOpenDevice()
            ? '<div class="rowcard-actions">' +
                '<button type="button" class="btn btn--quiet" data-act="sign-out-phone">SIGN OUT OF THIS PHONE</button>' +
              '</div>' +
              '<p class="sub">This phone stays signed in. SIGN OUT puts the \u201cWho\u2019s using this phone?\u201d screen back; ' +
                'nothing is lost.</p>'
            : '<div class="rowcard-actions">' +
                '<button type="button" class="btn btn--quiet" data-act="lock-now">LOCK NOW</button>' +
                '<button type="button" class="btn btn--danger" data-act="remove-device">REMOVE THIS DEVICE</button>' +
              '</div>' +
              '<p class="sub">LOCK NOW asks for the PIN again and keeps this phone registered. ' +
                'REMOVE THIS DEVICE signs it out for good.</p>') +
          '<div id="devBody"><p class="empty">Loading…</p></div>' +
        '</section>';
      return loadDevices();
    }
    if (which === 'preview') {
      el('main').innerHTML = head +
        '<section class="card">' +
          '<p>Open the Driver app in <strong>preview</strong>. It runs on made-up stops, ' +
            'sends nothing, and cannot touch a real route, a real customer, or the money.</p>' +
          '<p class="sub">Nothing you do in preview counts as a delivery, as revenue, ' +
            'as truck capacity, or as anyone\u2019s performance.</p>' +
          '<a class="btn btn--primary btn--big" href="/?preview=1" target="_blank" rel="noopener">' +
            'OPEN DRIVER PREVIEW</a>' +
        '</section>';
      return;
    }
    /* about */
    el('main').innerHTML = head +
      '<section class="card">' +
        '<dl class="kvlist">' +
          '<div class="kv"><dt>Operator build</dt><dd>' + esc(OPERATOR_BUILD) + '</dd></div>' +
          '<div class="kv"><dt>Signed in as</dt><dd>' + esc(IDENTITY_NAME[state.identity] || state.identity) + '</dd></div>' +
          '<div class="kv"><dt>Phone storage</dt><dd>' + (state.storagePersistent ? 'Persistent' : 'Normal') + '</dd></div>' +
        '</dl>' +
      '</section>';
  }

  /* SYSTEM HEALTH — the one screen the launch runbook points at (Part 28).
   *
   * Six lines, in the order a person worries about them, and every line says
   * what still works when it is red. That last part is the whole point: this
   * screen exists to STOP a Saturday panic, not to start one. A missing map is
   * not an emergency and must not be dressed as one.
   *
   * Nothing here is a live provider call. It reports what HSF already knows,
   * which is why it is safe to open on a bad morning. */

  var HEALTH_PILL = {
    Healthy: 'pill--assigned', Working: 'pill--assigned', Automatic: 'pill--assigned',
    'App-open only': 'pill--warn', Waiting: 'pill--warn', 'Not set up': 'pill--warn',
    Estimating: 'pill--warn', Off: 'pill--warn', Stopped: 'pill--bad'
  };

  /* The states that mean "nothing to do here". Everything else, whatever colour
     it is drawn in, has to change the sentence at the top of the screen. */
  var HEALTH_FINE = { Healthy: 1, Working: 1, Automatic: 1, 'App-open only': 1, Waiting: 1 };

  function healthLine(title, state, says, fine) {
    return '<div class="rowcard">' +
      '<div class="rowcard-top"><strong>' + esc(title) + '</strong>' +
        '<span class="pill ' + (HEALTH_PILL[state] || '') + '">' + esc(state) + '</span></div>' +
      '<p class="rowcard-meta">' + esc(says) + '</p>' +
      (fine ? '<p class="rowcard-meta">' + esc(fine) + '</p>' : '') +
      '</div>';
  }

  function agoWords(iso) {
    if (!iso) return null;
    var mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (!isFinite(mins)) return null;
    if (mins < 2) return 'just now';
    if (mins < 90) return mins + ' minutes ago';
    var hrs = Math.round(mins / 60);
    if (hrs < 36) return hrs + ' hours ago';
    return Math.round(hrs / 24) + ' days ago';
  }

  /* RECORDING A SATURDAY HSF DID NOT WATCH (5.0H.54, Parts 11-13).
   *
   * A manual day is dispatched in one decision and a handful of texts. Recording
   * it one delivery at a time afterwards would cost ten flows for a day that
   * cost four — which is the exact asymmetry this product exists to remove. So
   * the whole day is one screen and one button.
   *
   * What it will not do is make the record prettier than the truth. There are
   * no boxes here for arrival times, drive times or stop order, because nobody
   * measured them; leaving them blank is the honest answer and a zero would be
   * a lie the learning layer would believe. */
  function loadManualDay() {
    var date = (el('md_date') || {}).value || state.routeDate;
    var host = el('mdBody');
    if (!host || !date) return;
    host.innerHTML = '<p class="empty">Loading…</p>';
    return api('/operator/manual-day?date=' + encodeURIComponent(date)).then(function (d) {
      state.manualDay = d;
      var orders = d.orders || [];
      if (!orders.length) {
        host.innerHTML = '<section class="card"><p class="empty">No orders for ' +
          esc(date) + '. Nothing to record.</p></section>';
        return;
      }
      var drivers = d.drivers || [];
      var marked = state.manualDayMark || [];
      host.innerHTML =
        (d.app_ran_this_day
          ? '<div class="note-inline"><strong>HSF sent routes for this day.</strong> ' +
            esc(d.note) + '</div>'
          : '') +
        '<section class="card">' +
          '<h2>' + orders.length + ' customer' + (orders.length === 1 ? '' : 's') +
            ' on ' + esc(date) + '</h2>' +
          '<label class="field"><span>Why was this day run by hand?' +
            '<span class="fmark fmark--req" aria-hidden="true">\u2605</span>' +
            '<span class="fmark-t">Required</span></span>' +
            '<input id="md_reason" placeholder="e.g. the app was unreachable Saturday morning"></label>' +
          orders.map(function (o) {
            if (o.already_recorded) {
              return '<div class="rowcard rowcard--done"><div class="rowcard-top">' +
                '<strong>' + esc(o.customer_name) + '</strong>' +
                '<span class="pill pill--assigned">Already recorded</span></div>' +
                '<p class="rowcard-meta">' + esc(o.already_on || '') + '</p></div>';
            }
            return '<div class="rowcard' + (marked.indexOf(o.order_id) !== -1 ? ' rowcard--focus' : '') +
              '" data-md-order="' + esc(o.order_id) + '">' +
              '<div class="rowcard-top"><strong>' + esc(o.customer_name) + '</strong>' +
                (o.amount_due_display
                  ? '<span class="pill">$' + esc(o.amount_due_display) + '</span>' : '') + '</div>' +
              '<p class="rowcard-meta">' + esc(o.address || '') + '</p>' +
              '<div class="mdrow">' +
                '<label class="field field--check"><input type="checkbox" class="md-del" checked>' +
                  '<span>Delivered</span></label>' +
                '<label class="field"><span>Driver</span><select class="md-drv">' +
                  '<option value="">Not sure</option>' +
                  drivers.map(function (dr) {
                    return '<option value="' + esc(dr.id) + '">' + esc(dr.name) + '</option>';
                  }).join('') + '</select></label>' +
                /* NOT SURE FIRST (5.0H.82). The first option is what gets saved when
                   nobody touches it, and "Collected" recorded money as received for
                   every delivery somebody only confirmed happened. */
                '<label class="field"><span>Money</span><select class="md-pay">' +
                  '<option value="UNKNOWN">Not sure</option>' +
                  '<option value="PAID">Collected</option>' +
                  '<option value="UNPAID">Still owed</option>' +
                '</select></label>' +
              '</div></div>';
          }).join('') +
          '<div id="md_result"></div>' +
          '<button type="button" class="btn btn--primary btn--big" data-act="md-save">' +
            'RECORD THIS DAY</button>' +
          '<p class="sub">No arrival times, drive times, stop order or driver ' +
            'positions are recorded — nobody measured them, and a made-up number ' +
            'would be worse than none.</p>' +
        '</section>';
      if (marked.length) landOn(host.querySelector('.rowcard--focus'));
    }).catch(function (e) {
      host.innerHTML = '<p class="err">' + esc(e.message) + '</p>';
    });
  }

  function saveManualDay() {
    var date = (el('md_date') || {}).value;
    var reason = (el('md_reason') || {}).value || '';
    var box = el('md_result');
    if (!String(reason).trim()) {
      if (box) box.innerHTML = '<div class="reread"><strong>Needs a reason.</strong> ' +
        'Say in a few words why this day was run by hand — it is the only ' +
        'explanation anybody reading it later will have.</div>';
      return;
    }
    var rows = Array.prototype.map.call(
      document.querySelectorAll('[data-md-order]'), function (n) {
        return {
          order_id: n.getAttribute('data-md-order'),
          delivered: !!(n.querySelector('.md-del') || {}).checked,
          driver_id: (n.querySelector('.md-drv') || {}).value || null,
          payment_state: (n.querySelector('.md-pay') || {}).value || 'UNKNOWN'
        };
      });
    if (!rows.length) return;
    if (box) box.innerHTML = '<p class="sub">Recording…</p>';
    return api('/operator/manual-day', { method: 'POST',
      body: { date: date, reason: reason, deliveries: rows } })
      .then(function (r) {
        toast(r.recorded_count + ' delivery(s) recorded');
        loadManualDay();
      })
      .catch(function (e) {
        if (box) box.innerHTML = '<div class="reread">' + esc(e.message) + '</div>';
      });
  }

  function loadHealth() {
    api('/operator/system-status').then(function (d) {
      var lines = [];
      var states = [];
      var line = function (title, state, says, fine) {
        states.push(state);
        return healthLine(title, state, says, fine);
      };

      /* 1. ORDERS. The only line on this screen that can stop wood going out,
            and even then only by leaving orders sitting in a Sheet. */
      var io = (d.intake && d.intake.overall) || 'NEVER_RUN';
      var newest = null;
      ((d.intake && d.intake.sources) || []).forEach(function (s2) {
        if (s2.last_success_at && (!newest || s2.last_success_at > newest)) newest = s2.last_success_at;
      });
      lines.push(line('Orders',
        io === 'HEALTHY' ? 'Healthy' : io === 'NEVER_RUN' ? 'Not set up' : 'Stopped',
        io === 'HEALTHY'
          ? 'New orders are arriving on their own. Last pull ' + (agoWords(newest) || 'recently') + '.'
          : io === 'NEVER_RUN'
            ? 'The automatic pull has never run. Orders are safe in the Sheets — use SYNC SOURCES NOW.'
            : 'The automatic pull has stopped. Orders are safe in the Sheets — use SYNC SOURCES NOW.',
        io === 'HEALTHY' ? null : 'Nothing is lost. Every order a customer submitted is in the Sheet.'));

      /* 2. ROAD ROUTING. */
      var road = (d.road && d.road.mode) || 'NONE';
      lines.push(line('Road routing',
        road === 'LIVE' ? 'Healthy' : 'Estimating',
        road === 'LIVE'
          ? 'Stop order and drive times come from real roads.'
          : 'HSF is planning on capacity, not roads. It will say so on the plan.',
        road === 'LIVE' ? null
          : 'The day still plans and sends. Read the stop order before you send it.'));

      /* 3. THE MAP — a picture of the day, not the day. */
      var mapOk = !!(d.map && d.map.browser_key_present);
      lines.push(line('Map', mapOk ? 'Working' : 'Off',
        mapOk ? 'The day draws on a map.' : 'The map will not draw.',
        mapOk ? null
          : 'Nothing else is affected. Routes, times, reloads and changes all work, ' +
            'and drivers never see the map.'));

      /* 4. DATA BACKUP. */
      var lastExp = d.backup && d.backup.last_export_at;
      lines.push(line('Data backup', 'Automatic',
        'The whole database can be put back to any moment in the last ' +
          ((d.backup && d.backup.automatic_window_days) || 30) + ' days.',
        lastExp ? 'Your own copy was last downloaded ' + agoWords(lastExp) + '.'
                : 'You have not downloaded your own copy yet. Data & backup → Export.'));

      /* 5. DRIVER LOCATION. App-open-only is today's normal, not a fault. */
      var loc = (d.location && d.location.health) || 'IDLE';
      lines.push(line('Driver location',
        loc === 'BACKGROUND' ? 'Healthy' : loc === 'APP_OPEN_ONLY' ? 'App-open only' : 'Waiting',
        loc === 'BACKGROUND'
          ? 'Drivers’ phones report while the app is in the background.'
          : loc === 'APP_OPEN_ONLY'
            ? 'Phones report only while a driver has the app open.'
            : 'No driver has shared location in the last 30 days.',
        'The route never depends on this. Progress comes from what the driver taps.'));

      /* 6. SOURCE RECOVERY. */
      lines.push(line('Source recovery', 'Healthy',
        'The app is a website, the data is at Cloudflare, the orders are in Google ' +
          'Sheets, and the code is in a private GitHub repository.',
        'Nothing about HSF lives on a computer. Losing a laptop loses nothing.'));

      /* THE ONE CALENDAR ITEM (Part 27). Silent until it matters. */
      var cal = d.calendar || {};
      var calHtml = cal.says
        ? '<section class="card card--warn"><h2>One thing needs doing</h2>' +
            '<p>' + esc(cal.says) + '</p>' +
            '<p class="rowcard-meta">Google Cloud → Billing. This is a money decision, ' +
              'so HSF will not do it for you.</p></section>'
        : '';

      /* WHAT LOOKS AFTER ITSELF, AND WHAT DOES NOT (Part 26). */
      var mine = (d.maintenance || []).filter(function (m) { return !m.automatic; });
      var auto = (d.maintenance || []).filter(function (m) { return m.automatic; });
      var maint =
        '<section class="card"><h2>What HSF asks of you</h2>' +
          '<p class="sub">The whole list. Nothing here is weekly.</p>' +
          '<div class="menu">' + mine.map(function (m) {
            return '<div class="rowcard"><div class="rowcard-top"><strong>' + esc(m.what) +
              '</strong><span class="pill">' + esc(m.when) + '</span></div>' +
              '<p class="rowcard-meta">' + esc(m.why) + '</p></div>';
          }).join('') + '</div>' +
          '<p class="sub">HSF looks after the rest on its own: ' +
            esc(auto.map(function (m) { return m.what.toLowerCase(); }).join(', ')) + '.</p>' +
        '</section>';

      /* THE SENTENCE AT THE TOP MUST AGREE WITH THE LINES UNDER IT.
         The first version only counted red, so a screen whose first line read
         "Orders — Not set up" was topped by "Everything that has to work is
         working". That is exactly the quiet contradiction this screen exists to
         prevent. */
      var unhappy = states.filter(function (st2) { return !HEALTH_FINE[st2]; });

      /* WHICH MODE CAN HSF RUN IN RIGHT NOW (5.0H.54, Part 47).
       *
       * A broken enhancement is not a broken business, and the words have to
       * say which. Orders being reachable is what decides whether the app can
       * plan a Saturday at all; the Sheet is what decides whether a person can.
       * The second one has never failed and does not depend on HSF. */
      var appMode = io === 'HEALTHY' || io === 'STALE';
      var modeHtml =
        '<div class="modebar">' +
          '<span class="mode ' + (appMode ? 'mode--on' : 'mode--off') + '">' +
            '<strong>APP MODE</strong> ' + (appMode ? 'available' : 'not available') + '</span>' +
          '<span class="mode mode--on"><strong>MANUAL MODE</strong> always available</span>' +
        '</div>' +
        '<p class="sub">' + (appMode
          ? 'Plan and send the Saturday as normal.'
          : 'Run the Saturday from the Google Sheet and text the drivers their ' +
            'routes — a normal way to run HSF. Record it afterwards in one ' +
            'action: MORE → Record a manual day.') + '</p>';

      el('healthBody').innerHTML =
        modeHtml +
        '<p class="sub">' +
          (unhappy.length === 0
            ? 'Everything that has to work is working.'
            : (unhappy.length === 1 ? 'One thing needs a look'
                                    : unhappy.length + ' things need a look') +
              ' — read it below. The wood still goes out either way.') + '</p>' +
        lines.join('');
      el('main').insertAdjacentHTML('beforeend', calHtml + maint);
    }).catch(function (e) {
      el('healthBody').innerHTML = '<p class="empty">Could not check just now (' +
        esc(e && e.message ? e.message : 'no answer') + '). That is this screen failing, ' +
        'not the delivery day.</p>';
    });
  }

  var SRC_PILL = { HEALTHY: 'pill--assigned', SLOW: 'pill--warn', STALLED: 'pill--bad', NEVER_CONNECTED: 'pill--warn' };

  function loadSources() {
    api('/operator/sources').then(function (d) {
      el('srcBody').innerHTML =
        d.sources.map(function (s2) {
          return '<div class="rowcard">' +
            '<div class="rowcard-top"><strong>' + esc(s2.label) + '</strong>' +
              '<span class="pill ' + (SRC_PILL[s2.state] || '') + '">' + esc(s2.state.replace(/_/g, ' ')) + '</span></div>' +
            '<p class="rowcard-meta">' + esc(s2.message) + '</p>' +
            '<p class="rowcard-meta">Sheet tab: ' + esc(s2.sheet_name) +
              ' · last row seen ' + (s2.last_row_seen || '—') +
              ' · ' + (s2.rows_imported || 0) + ' order(s) imported</p>' +
            (s2.last_error ? '<p class="rowcard-meta"><strong>Last error:</strong> ' + esc(s2.last_error) + '</p>' : '') +
            '<div class="rowcard-actions">' +
              '<button type="button" class="btn btn--primary btn--sm" data-act="sync-source" ' +
                'data-id="' + esc(s2.id) + '">SYNC SOURCES NOW</button>' +
            '</div></div>';
        }).join('') +
        '<p class="sub">' + esc(d.fallback_note) + '</p>' +
        (d.review_stats && d.review_stats.rows
          ? '<p class="sub">Reviews: ' + d.review_stats.rows + ' row(s) synced · ' +
            d.review_stats.needs_match + ' still to match · ' +
            d.review_stats.thanked + ' thanked.</p>'
          : '') +
        (d.needs_review.length
          ? '<h3 style="margin-top:16px">Rows that need a look (' + d.needs_review.length + ')</h3>' +
            d.needs_review.map(function (r) {
              return '<div class="rowcard"><div class="rowcard-top"><strong>' +
                esc(r.customer_name || 'Unreadable row') + '</strong>' +
                '<span class="pill pill--warn">REVIEW</span></div>' +
                '<p class="rowcard-meta">' + esc(r.source_label || '') +
                  ' row ' + (r.row_number || '?') + ' · ' + esc(r.review_reason || '') + '</p></div>';
            }).join('')
          : '') +
        '<h3 style="margin-top:16px">Recently imported</h3>' +
        (d.recent_rows.length
          ? d.recent_rows.slice(0, 10).map(function (r) {
              return '<div class="rowcard"><div class="rowcard-top"><strong>' +
                esc(r.customer_name || '(no canonical order)') + '</strong>' +
                '<span class="sub">' + esc((r.imported_at || '').slice(0, 16).replace('T', ' ')) + '</span></div>' +
                '<p class="rowcard-meta">' + esc(r.source_label || 'manual') +
                  (r.row_number ? ' row ' + r.row_number : '') + '</p></div>';
            }).join('')
          : '<p class="empty">Nothing imported yet.</p>');
    }).catch(function (err) { el('srcBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  /* Recovery by paste. The deployment has no Google credentials, so this button
     does exactly what it says rather than pretending to reach the sheet. */
  function openSyncSheet(sourceId) {
    openSheet({
      title: 'Sync from the sheet',
      subtitle: 'Paste the rows, including the header line',
      okLabel: 'IMPORT',
      focus: '#sync_text',
      body: fieldHtml('sync_text', 'Rows from the sheet', '', { textarea: true, rows: 10 }) +
        '<p class="sub">Rows already imported are skipped, and two rows for the same ' +
          'customer still become one delivery. Nothing is written back to the sheet.</p>',
      onSave: function () {
        if (!val('sync_text')) return Promise.reject(new Error('Paste the rows first.'));
        return api('/operator/sources', {
          method: 'POST', body: { source_id: sourceId, text: val('sync_text') }
        }).then(function (res) {
          openInfo('Sync finished',
            '<p>' + res.new_orders + ' new order(s), ' + res.duplicates_collapsed +
            ' duplicate(s) collapsed' + (res.ambiguous ? ', ' + res.ambiguous + ' needing review' : '') + '.</p>');
          loadSources();
        });
      }
    });
  }

  /* The private thank-you. Read it, send it yourself, then confirm. */
  function openThankSheet(reviewId) {
    api('/operator/thank-reviewer').then(function (d) {
      var row = (d.due || []).filter(function (r) { return r.review_event_id === reviewId; })[0];
      if (!row) { toast('That one is no longer waiting'); return renderToday(); }
      openSheet({
        title: row.critical ? 'Follow up on a review' : 'Thank a reviewer',
        subtitle: row.reviewer_name + (row.customer_name ? ' · ' + row.customer_name : '') +
          (row.rating ? ' · ' + row.rating + ' star' : ''),
        okLabel: 'I SENT IT',
        body:
          (row.critical
            ? '<p class="note-inline"><strong>This was not a good review.</strong> ' +
              'The cheerful thank-you is deliberately not offered here.</p>'
            : '') +
          (row.last_name_needed
            ? '<p class="note-inline note-inline--warn">' + esc(lastNameNeededWords()) + '</p>' : '') +
          '<p class="sub">Text to ' + esc(row.phone) + '</p>' +
          '<textarea id="thankText" rows="6" style="width:100%;font:inherit;padding:10px">' +
            esc(row.suggested_text || '') + '</textarea>' +
          '<button type="button" class="btn btn--dark" id="thankCopy">COPY THE TEXT</button>' +
          '<p class="sub">Send it from Messages, then confirm below. This is separate ' +
            'from replying to the review on Google.</p>',
        onSave: function () {
          return api('/operator/thank-reviewer', {
            method: 'POST',
            body: { review_event_id: reviewId, action: 'SENT', body_text: val('thankText') }
          }).then(function (res) {
            toast(res.already ? 'Already recorded' : 'Recorded as sent');
            renderToday();
          });
        }
      });
      var copy = document.getElementById('thankCopy');
      if (copy) copy.addEventListener('click', function () {
        var t = document.getElementById('thankText');
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(t.value).then(function () { toast('Copied'); },
              function () { t.select(); });
            return;
          }
        } catch (e) { /* fall through */ }
        t.select();
      });
    }).catch(function (err) { toast('Could not open: ' + err.message); });
  }

  function recordThanks(reviewId, action) {
    return api('/operator/thank-reviewer', {
      method: 'POST', body: { review_event_id: reviewId, action: action }
    }).then(function () { toast('Recorded'); renderToday(); })
      .catch(function (err) { toast('Failed: ' + err.message); });
  }

  function loadPreferred() {
    api('/operator/roster').then(function (d) {
      state.roster = d.drivers;
      var drivers = d.drivers.filter(function (r) {
        var role = String(r.role || '').toUpperCase();
        return role === '' || role === 'DRIVER' || role === 'BOTH';
      });
      var pref = drivers.filter(function (r) { return r.preferred_group; });
      var rest = drivers.filter(function (r) { return !r.preferred_group; });

      el('prefBody').innerHTML =
        '<h3>Preferred (' + pref.length + ')</h3>' +
        (pref.length ? pref.map(function (r) {
          return '<div class="rowcard"><div class="rowcard-top"><strong>' + esc(r.display_name) + '</strong>' +
            '<span class="pill ' + (r.training_status === 'READY' ? 'pill--assigned' : 'pill--bad') + '">' +
            (r.training_status === 'READY' ? 'TRAINED' : 'NEEDS TRAINING') + '</span></div>' +
            '<div class="rowcard-actions"><button type="button" class="btn btn--quiet btn--sm" ' +
              'data-act="pref-off" data-id="' + esc(r.id) + '">REMOVE</button></div></div>';
        }).join('') : '<p class="empty">Nobody is marked preferred.</p>') +
        '<h3 style="margin-top:16px">Everyone else</h3>' +
        rest.map(function (r) {
          return '<div class="rowcard"><div class="rowcard-top"><strong>' + esc(r.display_name) + '</strong>' +
            '<span class="pill ' + (r.training_status === 'READY' ? 'pill--assigned' : 'pill--bad') + '">' +
            (r.training_status === 'READY' ? 'TRAINED' : 'NEEDS TRAINING') + '</span></div>' +
            '<div class="rowcard-actions"><button type="button" class="btn btn--ok btn--sm" ' +
              'data-act="pref-on" data-id="' + esc(r.id) + '">MAKE PREFERRED</button></div></div>';
        }).join('');
    }).catch(function (err) { el('prefBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  function loadStandards() {
    api('/operator/standards').then(function (d) {
      var st = d.standards, i = st.inputs;
      el('stdBody').innerHTML =
        '<p class="sub">Active revision <strong>' + esc(st.rev) + '</strong>' + (st.note ? ' — ' + esc(st.note) : '') + '</p>' +
        '<div class="row">' +
          ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map(function (k) {
            return '<label class="field"><span>' + k + ' count</span>' +
              '<input type="number" id="c_' + k + '" value="' + esc(i[k].count) + '"></label>' +
              '<label class="field"><span>' + k + ' price $</span>' +
              '<input type="number" step="0.01" id="p_' + k + '" value="' + esc(i[k].price) + '"></label>';
          }).join('') +
        '</div>' +
        '<div class="row">' +
          '<label class="field"><span>Dump discount %</span><input type="number" step="0.1" id="s_dump" value="' + esc(i.dump_discount_percent) + '"></label>' +
          '<label class="field"><span>Better Value %</span><input type="number" id="s_bv" value="' + esc(i.better_value_percent) + '"></label>' +
          '<label class="field"><span>Recheck tolerance %</span><input type="number" id="s_rt" value="' + esc(i.recheck_tolerance_percent) + '"></label>' +
        '</div>' +
        '<button type="button" class="btn btn--primary" id="saveStd">SAVE STANDARDS</button>' +
        '<h3 style="margin-top:18px">Derived automatically</h3>' +
        '<table class="grid"><tr><th>Package</th><th>Count</th><th>Price</th><th>Dumped</th></tr>' +
          st.derived.packages.map(function (p) {
            return '<tr><td>' + esc(p.label) + (p.derived_from ? ' <span class="pill">' + esc(p.derived_from) + '</span>' : '') +
              '</td><td>' + esc(p.count) + '</td><td>$' + esc(p.price_display) + '</td><td>$' + esc(p.dumped_display) + '</td></tr>';
          }).join('') + '</table>' +
        '<h3 style="margin-top:14px">Custom pricing curve (derived)</h3>' +
        '<table class="grid"><tr><th>Pieces</th><th>Segment</th><th>Total</th></tr>' +
          st.derived.custom_curve.map(function (c) {
            return '<tr><td>' + esc(c.count) + '</td><td>' + esc(c.segment) + '</td><td>$' + esc(c.total_display) + '</td></tr>';
          }).join('') + '</table>';
      el('saveStd').addEventListener('click', function () {
        var body = { note: 'Operator edit from the Operator app' };
        ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].forEach(function (k) {
          body[k] = { count: el('c_' + k).value, price: el('p_' + k).value };
        });
        body.dump_discount_percent = el('s_dump').value;
        body.better_value_percent = el('s_bv').value;
        body.recheck_tolerance_percent = el('s_rt').value;
        api('/operator/standards', { method: 'POST', body: body })
          .then(function (r) { toast('Saved as revision ' + r.standards.rev + ' — everything derived updated.'); loadStandards(); })
          .catch(function (err) { toast('Rejected: ' + err.message); });
      });
    }).catch(function (err) { el('stdBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  var RESPONSE_LABEL = {
    NOT_ASKED: 'NOT ASKED',
    PENDING: 'WAITING FOR REPLY',
    YES: 'AVAILABLE',
    NO: 'NOT AVAILABLE'
  };
  var RESPONSE_PILL = {
    NOT_ASKED: '', PENDING: 'pill--warn', YES: 'pill--assigned', NO: 'pill--bad'
  };

  function prettyTime(hhmm) {
    if (!hhmm) return '—';
    var p = String(hhmm).split(':');
    var h = parseInt(p[0], 10);
    var ampm = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + (p[1] || '00') + ' ' + ampm;
  }
  function prettyClock(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function loadAvailability() {
    api('/operator/availability?date=' + encodeURIComponent(state.routeDate)).then(function (d) {
      var c = d.counts || {};

      /* ONE WAY TO ASK (owner rule 2026-10-11, operator-release-b-1). This screen used to carry its own group-chat text
         (COPY THE MESSAGE), START AVAILABILITY CHECK and WIDEN TO MORE DRIVERS. Drivers are asked by one group text, in two
         steps (the team, then everyone else), in the drivers sheet; this screen opens it and records the answers. */
      el('availBody').innerHTML =
        '<div class="card">' +
          '<h3>' + esc(d.delivery_date) + '</h3>' +
          '<p class="sub">Proposed start <strong>' + esc(prettyTime(d.proposed_start)) + '</strong>' +
            ' · expected done about <strong>' + esc(prettyTime(d.estimated_end)) + '</strong></p>' +
          '<p class="sub">' + esc(d.note_for_operator) + '</p>' +
        '</div>' +

        '<div class="card">' +
          '<h3>1. Ask the drivers</h3>' +
          '<p class="sub">Drivers are asked by one group text, the team first and everyone else only if the day is still short.</p>' +
          '<button type="button" class="btn btn--primary" data-act="outreach-open" data-date="' + esc(d.delivery_date) + '">ASK DRIVERS</button>' +
        '</div>' +

        '<div class="card">' +
          '<h3>2. Record the answers</h3>' +
          '<p class="sub">' +
            c.available + ' available · ' + c.waiting_for_reply + ' waiting for a reply · ' +
            c.not_available + ' not available · ' + c.not_asked + ' not asked</p>' +
          '<div class="rowcards">' +
            d.drivers.filter(function (r) {
              var role = String(r.role || '').toUpperCase();
              return role === '' || role === 'DRIVER' || role === 'BOTH';
            }).map(function (r) {
              var resp = r.response || 'NOT_ASKED';
              return '<div class="rowcard">' +
                '<div class="rowcard-top"><strong>' + esc(r.display_name) + '</strong>' +
                  '<span class="pill ' + (RESPONSE_PILL[resp] || '') + '">' +
                    esc(RESPONSE_LABEL[resp] || resp) + '</span></div>' +
                (r.alt_status === 'PROPOSED'
                  ? '<p class="rowcard-meta">ALTERNATE TIME PROPOSED: ' +
                    esc(prettyTime(r.alt_start)) + ' → ' + esc(prettyTime(r.alt_end)) + '</p>'
                  : '') +
                '<p class="rowcard-meta">' + (r.preferred_group ? 'Preferred driver · ' : '') +
                  esc(prettyTime(r.requested_start)) + ' → ' + esc(prettyTime(r.estimated_end)) + '</p>' +
                '<div class="rowcard-actions">' +
                  '<button type="button" class="btn btn--ok btn--sm" data-act="avail" ' +
                    'data-id="' + esc(r.driver_id) + '" data-resp="YES">CAN DRIVE</button>' +
                  '<button type="button" class="btn btn--quiet btn--sm" data-act="avail" ' +
                    'data-id="' + esc(r.driver_id) + '" data-resp="NO">CAN\u2019T</button>' +
                '</div></div>';
            }).join('') +
          '</div>' +
        '</div>';
    }).catch(function (err) { el('availBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  /* HISTORICAL REVIEW BONUS — VERIFY BEFORE PAYING (P5C, 2026-09-20).
   *
   * Deliberately not a PAY button. It states what HSF does and does not know about whether this
   * $5 already changed hands, and asks a question only the owner can answer. The wording exists
   * because the honest answer here is "we have no record", and "no record" read as "not paid"
   * is how somebody gets paid twice. */
  function reviewBonusVerifySheet(matchId, stopId, decision) {
    var prior = (decision && decision.prior_payment) || null;
    var known = prior && prior.known;
    openSheet({
      title: 'Historical review bonus — verify before paying',
      subtitle: 'This review is older than HSF’s own bonus record.',
      okLabel: 'YES, PAY THE $5', cancelLabel: 'Leave it',
      staticActions: true,
      body:
        '<div class="note-inline">' +
          '<strong>' + esc(decision && decision.driver_name
            ? decision.driver_name + ' would be credited $5'
            : 'A $5 credit is being considered') + '</strong>' +
          '<br><span class="sub">' + esc((decision && decision.policy) || '') + '</span>' +
        '</div>' +
        '<div class="' + (known ? 'note-inline' : 'note-inline note-inline--warn') + '">' +
          '<strong>' + esc(known ? 'What HSF found' : 'HSF has no record either way') + '</strong>' +
          (known
            ? (prior.evidence || []).map(function (e) {
                return '<br><span class="sub">· ' + esc(e.detail) + '</span>';
              }).join('')
            : '<br><span class="sub">Nothing in HSF’s bonus record, and nothing in the ' +
              'sheet’s bonus column. That is not the same as knowing it was never paid — ' +
              'only you know whether this one was already handed over.</span>') +
        '</div>',
      onSave: function () {
        return api('/operator/reviews', { method: 'POST', body: {
          review_match_id: matchId, route_stop_id: stopId, confirm_bonus: true } })
          .then(function (r) {
            toast(r.bonus_id ? '$5 credited' : 'Nothing was credited');
            loadReviews();
          });
      }
    });
  }

  /* A PRECISE QUESTION, NOT A DATA DUMP (P5C).
   *
   * A review reaches POSSIBLE when the names line up and nothing else does — plausible, and not
   * enough to move money. So it becomes one short question with the evidence HSF actually has,
   * and two answers. Reviews with nothing to go on are NOT shown here: an unanswerable question
   * is noise, and noise is what stops a list being read. */
  function possibleMatchBlock(d) {
    var rows = (d.matches || []).filter(function (m) { return m.tier === 'POSSIBLE'; });
    if (!rows.length) return '';
    return '<h3 style="margin-top:16px">' +
        esc(rows.length === 1 ? '1 review needs you' : rows.length + ' reviews need you') +
      '</h3>' +
      rows.slice(0, 20).map(function (m) {
        return '<div class="rowcard" data-review="' + esc(m.id) + '">' +
          '<strong>' + esc(m.reviewer_name || 'A reviewer') + '</strong>' +
          (m.review_date ? '<br><span class="sub">Reviewed ' + esc(m.review_date) + '</span>' : '') +
          '<br><span class="sub">Looks like: ' + esc(m.customer_name || 'a completed delivery') +
            (m.driver_name ? ' · delivered by ' + esc(m.driver_name) : '') + '</span>' +
          '<br><span class="sub">' + esc(m.tier_words || '') + '</span>' +
          '<div class="rowcard-actions">' +
            (m.route_stop_id
              ? '<button type="button" class="btn btn--primary btn--sm" data-act="review-match" ' +
                  'data-id="' + esc(m.id) + '" data-stop="' + esc(m.route_stop_id) + '">' +
                  'YES, THAT IS THEM</button>'
              : '') +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="review-reject" ' +
              'data-id="' + esc(m.id) + '">NOT ENOUGH EVIDENCE</button>' +
          '</div>' +
        '</div>';
      }).join('');
  }

  function tierShort(tier) {
    if (tier === 'CONFIDENT') return 'Confident';
    if (tier === 'POSSIBLE') return 'Possible';
    return 'Unmatched';
  }

  /* One line: how many of these could ever become somebody's $5. */
  function attributionHeadline(a) {
    if (!a || !a.reviews) return 'No reviews imported yet';
    if (!a.bonus_eligible) return 'No review can be credited to a driver yet';
    return a.bonus_eligible === 1 ? '1 review is ready to credit a driver'
                                  : a.bonus_eligible + ' reviews are ready to credit a driver';
  }

  function loadReviews() {
    api('/operator/reviews').then(function (d) {
      el('revBody').innerHTML =
        /* WHAT CAN EVER PAY ANYBODY (P5B, 2026-09-20).
         *
         * The owner asked how many of these reviews can be attributed to a driver. On the day
         * this was built the answer was none — and the reason was not a matching failure: not
         * one of the 168 imported reviews carried a star rating, and the rating IS the rule.
         * A screen reporting "0 credits" without that sentence is indistinguishable from a
         * broken screen, so the reason is printed beside the number. */
        /* ONE PANEL, NOT TWO. When the source cannot ever pay anybody, the warning below says
           so AND names the column to add — so this one would be the same sentence twice, in the
           same colour, above it. It is shown only when the counts are the interesting part. */
        (d.attribution && !(d.source_truth && !d.source_truth.can_ever_pay && d.source_truth.reviews)
          ? '<div class="note-inline"><strong>' + esc(attributionHeadline(d.attribution)) + '</strong>' +
              '<br><span class="sub">' + esc(d.attribution.words || '') + '</span>' +
            '</div>'
          : '') +

        /* WHETHER THE SOURCE CAN EVER PAY ANYBODY (P5C, 2026-09-20).
         *
         * The review sheet reported HEALTHY while carrying data that could never produce a
         * bonus: no rating column at all, and one bulk confirmation date repeated on all 168
         * rows. "Healthy" was true and useless. This says what is missing and names the exact
         * column to add, because the fix is the owner's and it is one column wide. */
        (d.source_truth && !d.source_truth.can_ever_pay && d.source_truth.reviews
          ? '<div class="note-inline note-inline--warn">' +
              '<strong>The review sheet is missing what a bonus needs</strong>' +
              '<br><span class="sub">' + esc(d.source_truth.words || '') + '</span>' +
              (d.source_truth.missing_fields || []).map(function (m) {
                return '<br><span class="sub">· Add a <strong>' + esc(m.column) +
                  '</strong> column — ' + esc(m.why) + '</span>';
              }).join('') +
            '</div>'
          : '') +

        /* THE ONLY REVIEWS THAT NEED A PERSON. Not a 168-row spreadsheet: the handful where
           HSF has a real candidate and will not choose between them on its own. */
        possibleMatchBlock(d) +
        '<p class="sub">$5 is credited only for a confirmed five-star review matched to a completed delivery — never for asking. ' +
          'Earned so far: <strong>$' + (d.bonuses.earned_cents / 100).toFixed(2) + '</strong> across ' + d.bonuses.earned_count + ' credit(s).</p>' +
        '<label class="field"><span>Paste reviewer names (one per line: Name | rating | date)</span>' +
          '<textarea class="msgbox" id="revPaste" placeholder="Jane Q Public | 5 | 2026-08-10"></textarea></label>' +
        '<button type="button" class="btn btn--primary btn--sm" id="revImport">IMPORT + MATCH</button>' +
        /* A CAPPED LIST THAT DOES NOT SAY SO (5.0H.21). The endpoint reports
           how many it is showing out of how many exist; ignoring that meant the
           201st review silently vanished, and with it somebody's $5. */
        (d.truncated
          ? '<p class="sub warn">' + esc(d.truncated_note || '') + '</p>'
          : '') +
        (d.matches.length
          ? '<table class="grid" style="margin-top:12px"><tr><th>Reviewer</th><th>Rating</th><th>Status</th><th>Driver</th><th>Credit</th></tr>' +
            d.matches.map(function (m) {
              return '<tr><td>' + esc(m.reviewer_name) + '</td><td>' + esc(m.rating || '—') + '</td>' +
                '<td><span class="pill ' + (m.status === 'MATCHED' ? 'pill--assigned' : 'pill--warn') + '">' +
                  esc(plainWords(REVIEW_MATCH_WORDS, m.status)) + '</span>' +
                  /* SHORT IN THE CELL, the full sentence in the headline above. A table on a
                     390px phone has no room for an explanation, and `NO_CANDIDATE` — which was
                     here before — is not one anyway. */
                  (m.tier ? ' <span class="pill">' + esc(tierShort(m.tier)) + '</span>' : '') + '</td>' +
                '<td>' + esc(m.driver_name || '—') + '</td>' +
                '<td>' + (m.bonus_id ? '$' + ((m.amount_cents || 0) / 100).toFixed(2) : '—') + '</td></tr>';
            }).join('') + '</table>'
          : '<p class="empty">No reviews imported yet.</p>') +

        /* NEEDS_REVIEW ROWS NEED SOMETHING TO PRESS (5.0H.21).

           The server has always accepted `{review_match_id, order_id}` to
           resolve an ambiguous review and `{review_match_id, reject: true}` to
           say it is not ours. The screen rendered neither, so a review matching
           two customers with the same name sat there forever and the driver's
           $5 could never be credited. The endpoint was finished; the workflow
           was not. */
        (function () {
          var open = d.matches.filter(function (m) { return m.status === 'NEEDS_REVIEW'; });
          if (!open.length) return '';
          return '<h3 class="h" style="margin-top:16px">Reviews waiting on you</h3>' +
            '<p class="sub">Each of these matched more than one delivery, or none. ' +
              'Nothing is credited until you say which.</p>' +
            open.map(function (m) {
              var cands = (m.evidence && m.evidence.exact_name_candidates) || [];
              return '<div class="ordercard">' +
                '<div class="ordercard-head"><strong>' + esc(m.reviewer_name) + '</strong>' +
                  '<span class="pill">' + esc(m.rating || '—') + ' star</span>' +
                  (m.review_date ? '<span class="pill">' + esc(m.review_date) + '</span>' : '') +
                '</div>' +
                (cands.length
                  ? '<p class="sub">Which delivery was this?</p>' +
                    cands.map(function (c) {
                      /* The endpoint resolves a match by STOP, not by order —
                         a customer can have more than one delivery, and the
                         bonus belongs to the driver who did this one. Sending
                         order_id got a 400 on every button. */
                      return '<button type="button" class="btn btn--ok btn--sm" ' +
                        'data-act="review-match" data-id="' + esc(m.id) + '" ' +
                        'data-stop="' + esc(c.route_stop_id) + '">' +
                        esc(c.customer_name) + ' · ' + esc(c.route_date || '') +
                        (c.driver_name ? ' · ' + esc(c.driver_name) : '') + '</button>';
                    }).join('')
                  : '<p class="sub">No completed delivery matches this name.</p>') +
                '<div style="margin-top:8px">' +
                  '<button type="button" class="btn btn--quiet btn--sm" ' +
                    'data-act="review-reject" data-id="' + esc(m.id) + '">' +
                    'NOT ONE OF OURS</button>' +
                '</div>' +
              '</div>';
            }).join('');
        })();
      el('revImport').addEventListener('click', function () {
        var lines = (el('revPaste').value || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
        if (!lines.length) { toast('Paste at least one line'); return; }
        var reviews = lines.map(function (l) {
          var parts = l.split('|').map(function (x) { return x.trim(); });
          return { reviewer_name: parts[0], rating: parts[1] ? Number(parts[1]) : 5, review_date: parts[2] || null, source: 'MANUAL' };
        });
        api('/operator/reviews', { method: 'POST', body: { reviews: reviews } })
          .then(function (r) { toast(r.matched + ' matched, ' + r.needs_review + ' need review'); loadReviews(); })
          .catch(function (err) { toast('Failed: ' + err.message); });
      });
    }).catch(function (err) { el('revBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  function loadPhotos() {
    api('/operator/photos').then(function (d) {
      el('photoBody').innerHTML =
        '<p class="sub">' + esc(d.storage_note) + '</p>' +
        (d.photos.length
          ? '<div class="gallery">' + d.photos.map(function (p) {
              return '<div><img src="' + esc(p.url) + '" alt="completion photo" loading="lazy">' +
                '<p class="sub">' + esc(p.customer_name || p.object_key) + '<br>' + esc(p.delivery_date || '') +
                ' · ' + esc(p.driver_name || '') + '</p></div>';
            }).join('') + '</div>'
          : '<p class="empty">No photo metadata yet. The live Driver app still texts photos — unchanged in this pass.</p>');
    }).catch(function (err) { el('photoBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  /* DATA & BACKUP — is everything safe, and can I have a copy?

     Those are the only two questions an owner has about his records, and
     neither of them is answered by the word "D1". No table counts, no schema
     version, no bytes. One sentence about whether the business's records are
     safe, and one button that puts the whole thing on his phone. */
  /* WHAT REAL SATURDAYS MEASURED — and, more usefully, what was thrown out.
     
     This is deliberately in MORE and deliberately not on TODAY. It is worth
     reading once a month, not once a morning, and a recommendation that showed
     up on the front screen would start reading as a chore. */
  function loadLearning() {
    var box = el('learnBody');
    if (!box) return;
    api('/operator/learning').then(function (d) {
      var t = d.totals || {};
      var recs = (d.recommendations || []).filter(function (r) { return r.recommend; });
      var quarantined = (d.observations || []).filter(function (o) {
        return o.quality === 'QUARANTINED'; });

      box.innerHTML =
        (recs.length
          ? recs.map(function (r) {
              return '<section class="card card--stage">' +
                '<p class="stage-when">' + esc(String(r.subject || '').replace('/', ' \u00b7 ')) + '</p>' +
                '<h2>Deliveries are taking ' +
                  (r.recommended_value > r.current_value ? 'longer' : 'less time') +
                  ' than planned</h2>' +
                '<div class="satfigs">' +
                  '<div class="satfig"><div class="satfig-v">' + esc(r.current_value) +
                    '</div><div class="satfig-l">planned now</div></div>' +
                  '<div class="satfig"><div class="satfig-v">' + esc(r.median_actual) +
                    '</div><div class="satfig-l">actually taking</div></div>' +
                  '<div class="satfig"><div class="satfig-v">' + esc(r.sample_size) +
                    '</div><div class="satfig-l">deliveries</div></div>' +
                '</div>' +
                '<p class="sub">' + esc(r.basis) + '</p>' +
                '<div class="rowcard-actions">' +
                  '<button type="button" class="btn btn--primary" data-act="rec-accept" ' +
                    'data-metric="' + esc(r.metric) + '" data-subject="' + esc(r.subject) + '" ' +
                    'data-value="' + esc(r.recommended_value) + '" ' +
                    'data-current="' + esc(r.current_value) + '">USE ' +
                    esc(r.recommended_value) + ' MINUTES</button>' +
                  '<button type="button" class="btn btn--quiet btn--sm" data-act="rec-keep" ' +
                    'data-metric="' + esc(r.metric) + '" data-subject="' + esc(r.subject) + '" ' +
                    'data-value="' + esc(r.recommended_value) + '">KEEP ' +
                    esc(r.current_value) + '</button>' +
                '</div>' +
              '</section>';
            }).join('')
          : '<section class="card card--clear"><h2>Nothing to change yet.</h2>' +
            '<p class="sub">' + (t.sample_size
              ? esc(t.sample_size) + ' clean delivery timing(s) recorded so far. It takes a ' +
                'few more Saturdays before the numbers mean anything.'
              : 'No Saturday has been measured yet. This fills in on its own as ' +
                'deliveries happen — there is nothing to set up.') + '</p></section>') +

        (quarantined.length
          ? '<section class="card"><h2>' + quarantined.length + ' set aside</h2>' +
            '<p class="sub">These were kept but not counted. Usually somebody finished the ' +
              'work and pressed the button later, which makes the clock wrong, not the delivery.</p>' +
            quarantined.slice(0, 12).map(function (o) {
              return '<div class="exc"><p class="exc-who">' +
                esc(String(o.delivery_date || '')) + ' \u00b7 ' + esc(String(o.subject || '')) +
                '</p><p class="exc-why">' + esc(o.quality_reason || '') + '</p></div>';
            }).join('') +
            '</section>'
          : '') +

        '<section class="card"><h2>How this works</h2>' +
          '<p class="sub">Nothing on this screen has changed anything by itself, and nothing ' +
            'ever will. Timings are collected from deliveries as they happen, anything odd is ' +
            'set aside rather than averaged in, and a number only moves when you say so.</p>' +
          '<p class="sub">Practice runs, tests and work from before go-live are never counted.</p>' +
        '</section>';
    }).catch(function (err) {
      box.innerHTML = '<section class="card"><p class="err">' + esc(err.message) + '</p></section>';
    });
  }

  function decideRecommendation(t, accept) {
    if (state.online === false) { toast('OFFLINE — nothing was changed.'); return; }
    api('/operator/learning', { method: 'POST', body: {
      action: accept ? 'ACCEPT' : 'KEEP',
      metric: t.getAttribute('data-metric'),
      subject: t.getAttribute('data-subject'),
      recommended_value: Number(t.getAttribute('data-value')),
      current_value: Number(t.getAttribute('data-current'))
    } }).then(function (res) {
      toast(accept ? 'Recorded — ' + res.sample_size + ' deliveries behind it' : 'Kept as it was');
      loadLearning();
    }).catch(function (err) { toast(err.message); });
  }

  function loadBackup() {
    var box = el('backupBody');
    if (!box) return;
    api('/operator/today?date=' + todayIso()).then(function () {
      box.innerHTML =
        '<section class="card card--clear">' +
          '<h2>Your records are safe.</h2>' +
          '<p class="sub">Every order, payment and delivery is stored on High School ' +
            'Firewood\u2019s own database, kept in more than one place, and rewindable ' +
            'to any point in the last 30 days if something is ever entered wrongly.</p>' +
          '<p class="sub">Nothing here is stored only on this phone.</p>' +
        '</section>' +
        '<section class="card">' +
          '<h2>Get a copy of everything</h2>' +
          '<p class="sub">Orders, deliveries, payments, expenses, drivers and trucks \u2014 ' +
            'as spreadsheets you can open anywhere, with a plain-English note explaining ' +
            'what each file is.</p>' +
          '<button type="button" class="btn btn--primary btn--big" id="dlAll">DOWNLOAD EVERYTHING</button>' +
          '<p class="sub" id="dlNote"></p>' +
        '</section>';
      var btn = el('dlAll');
      if (!btn) return;
      btn.addEventListener('click', function () {
        btn.disabled = true;
        el('dlNote').textContent = 'Putting it together\u2026';
        fetch('/api/operator/export-business-data', {
          headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store'
        }).then(function (r) {
          if (!r.ok) throw new Error('That did not work. Try again in a moment.');
          return r.blob();
        }).then(function (b) {
          var u = URL.createObjectURL(b);
          var link = document.createElement('a');
          link.href = u;
          link.download = 'high-school-firewood-' + todayIso() + '.zip';
          document.body.appendChild(link); link.click(); link.remove();
          URL.revokeObjectURL(u);
          el('dlNote').textContent = 'Saved to this phone.';
          btn.disabled = false;
        }).catch(function (err) {
          el('dlNote').textContent = err.message;
          btn.disabled = false;
        });
      });
    }).catch(function (err) {
      box.innerHTML = '<section class="card"><p class="err">' + esc(err.message) + '</p></section>';
    });
  }

  function loadExport() {
    api('/operator/export?entity=ALL').then(function (d) {
      el('expBody').innerHTML =
        '<p class="sub">' + esc(d.note) + '</p>' +
        '<div>' + d.available_entities.map(function (e) {
          return '<a class="btn btn--quiet btn--sm" style="margin:0 6px 6px 0;display:inline-block;text-decoration:none" ' +
            'href="#" data-export="' + esc(e) + '">' + esc(e) + ' CSV</a>';
        }).join('') + '</div>';
      Array.prototype.forEach.call(el('expBody').querySelectorAll('[data-export]'), function (a) {
        a.addEventListener('click', function (ev) {
          ev.preventDefault();
          var entity = a.getAttribute('data-export');
          /* The export needs the bearer token, so fetch it and save the blob. */
          fetch('/api/operator/export?entity=' + encodeURIComponent(entity) + '&format=csv', {
            headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store'
          }).then(function (r) { return r.blob(); }).then(function (b) {
            var u = URL.createObjectURL(b);
            var link = document.createElement('a');
            link.href = u; link.download = 'hsf-' + entity + '.csv';
            document.body.appendChild(link); link.click(); link.remove();
            URL.revokeObjectURL(u);
          }).catch(function (err) { toast('Export failed: ' + err.message); });
        });
      });
    }).catch(function (err) { el('expBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  function loadDevices() {
    api('/operator/enroll').then(function (d) {
      el('devBody').innerHTML =
        '<table class="grid"><tr><th>Identity</th><th>Device</th><th>Last seen</th><th></th></tr>' +
        d.devices.map(function (v) {
          return '<tr><td>' + esc(v.identity) + '</td><td>' + esc(v.label || '—') +
            (v.active ? '' : ' <span class="pill pill--bad">REVOKED</span>') + '</td>' +
            '<td>' + esc(v.last_seen_at ? new Date(v.last_seen_at).toLocaleString() : 'never') + '</td>' +
            '<td>' + (v.active ? '<button type="button" class="btn btn--quiet btn--sm" data-act="revoke-dev" data-id="' + esc(v.id) + '">Revoke</button>' : '') + '</td></tr>';
        }).join('') + '</table>';
    }).catch(function (err) { el('devBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  /* DRIVERS & TRUCKS (operator-p0-operability-1).

     THREE READS AT ONCE, AND THE ROSTER DRAWS THE MOMENT IT ARRIVES. This waited for the phones,
     then the roster, then the trucks, one after another, and drew nothing until the second had
     answered; the server side of the roster then paid two or three database round trips per
     driver, so a forty-name roster was a minute of blank screen. The roster is the screen. The
     phones, the trucks and the day's staffing answers fill in around it when they land, and none
     of them can hold it back or wipe it when it fails.

     FOUR SEPARATE TRUTHS PER DRIVER, drawn as four separate things: whether he said YES for the
     day being planned (staffing), whether he is trained (training), whether his phone is paired,
     and what truck HSF can plan him with. Marking somebody trained never commits him; the two
     columns say so by being two columns. Every driving driver gets EDIT TRUCK here, whether or
     not a truck is on file, because this is the screen the plan sends the owner to. */
  function rosterStaffingHtml(a) {
    if (a === null) return '<span class="sub">Not read</span>';
    if (a === undefined) return '<span class="sub">…</span>';
    var r = String((a && a.response) || 'NOT_ASKED').toUpperCase();
    if (r === 'YES') {
      return String((a && a.alt_status) || '').toUpperCase() === 'PROPOSED'
        ? '<span class="pill pill--warn">YES, HOURS PROPOSED</span>'
        : '<span class="pill pill--assigned">COMMITTED (YES)</span>';
    }
    if (r === 'PENDING') return '<span class="pill pill--warn">ASKED, NO REPLY</span>';
    if (r === 'NO') return '<span class="pill pill--bad">NOT AVAILABLE</span>';
    /* "Not sure" is an answer, and it is not a yes: never shown as unasked, never as committed. */
    if (r === 'MAYBE' || r === 'UNSURE') return '<span class="pill pill--warn">MAYBE \u2014 NOT COMMITTED</span>';
    if (r !== 'NOT_ASKED') return '<span class="pill pill--warn">ANSWERED: ' + esc(r.replace(/_/g, ' ')) + ' \u2014 NOT COMMITTED</span>';
    return '<span class="pill">NOT ASKED</span>';
  }
  function rosterPhonesHtml(r, devices) {
    var mine = (devices || []).filter(function (v) { return v.driver_id === r.id && v.active; });
    return (Number(r.device_count) > 1
        ? '<span class="pill pill--bad">' + Number(r.device_count) + ' PHONES</span>'
        : (r.device_count ? '<span class="pill pill--assigned">PAIRED</span>'
                          : '<span class="pill pill--bad">NOT PAIRED</span>')) +
      /* Each phone by name, each with its own Revoke: the owner's one control now that phones
         pair themselves. */
      mine.map(function (v) {
        return '<div class="sub" style="margin-top:4px">' + esc(v.label || 'phone') +
          ' <button type="button" class="btn btn--quiet btn--sm" data-act="revoke-driver-dev" ' +
          'data-id="' + esc(v.id) + '">Revoke</button></div>';
      }).join('');
  }
  function rosterTableHtml(d, forDate) {
    return '<p class="sub">' + d.counts.total + ' active · ' + d.counts.ready + ' READY · ' +
        d.counts.needs_training + ' need training · ' + d.counts.paired + ' phone(s) paired</p>' +
      '<p class="sub">Staffing is for <strong>' + esc(satDateWords(forDate)) + '</strong> (the day on ROUTES). ' +
        'Training says whether somebody may drive; it never puts him on a day.</p>' +
      '<table class="grid roster-grid"><tr><th>Driver</th><th>Staffing ' + esc(forDate.slice(5).replace('-', '/')) + '</th>' +
        '<th>Training</th><th>Phone</th><th>Truck</th><th>Actions</th></tr>' +
      d.drivers.map(function (r) {
        var who = '<td><b data-driver-name="' + esc(r.id) + '">' + esc(r.display_name) + '</b>' +
          (r.preferred_group ? '<br><span class="pill pill--assigned">PREFERRED</span>' : '') +
          '<br><span class="sub">' + esc(roleLabel(r)) + '</span>' +
          (r.notes ? '<br><span class="sub">' + esc(r.notes) + '</span>' : '') +
          /* RENAME (operator-release-b-3): the same person under a new name. Importing the new spelling would have made a
             second driver; this changes the one name and nothing else. */
          '<br><button type="button" class="btn btn--quiet btn--sm" data-act="rename-driver" data-id="' + esc(r.id) + '">EDIT NAME</button></td>';
        if (!drivesRole(r)) {
          /* A splitter has no delivery training status, no phone to pair and no truck. */
          return '<tr>' + who + '<td><span class="pill">—</span></td><td><span class="pill">—</span></td>' +
            '<td><span class="pill">—</span></td><td><span class="pill">—</span></td>' +
            '<td><span class="sub">Splitter — not a delivery driver</span></td></tr>';
        }
        return '<tr data-roster-driver="' + esc(r.id) + '">' + who +
          '<td data-staff-for="' + esc(r.id) + '">' + rosterStaffingHtml(undefined) + '</td>' +
          '<td><span class="pill ' + (r.training_status === 'READY' ? 'pill--assigned' : 'pill--bad') + '">' +
            (r.training_status === 'READY' ? 'TRAINED / READY' : 'NEEDS TRAINING') + '</span></td>' +
          '<td data-phones-for="' + esc(r.id) + '">' + rosterPhonesHtml(r, state.driverDevices || []) + '</td>' +
          '<td data-truck-for="' + esc(r.id) + '"><span class="sub">…</span></td>' +
          '<td><button type="button" class="btn btn--primary btn--sm" data-act="fix-truck" data-id="' + esc(r.id) + '">EDIT TRUCK</button>' +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="pair-driver" data-id="' + esc(r.id) + '">PAIR PHONE</button>' +
            (r.training_status === 'READY'
              ? '<button type="button" class="btn btn--quiet btn--sm" data-act="mark-needs-training" data-id="' + esc(r.id) + '">MARK NEEDS TRAINING</button>'
              : '<button type="button" class="btn btn--ok btn--sm" data-act="mark-trained" data-id="' + esc(r.id) + '">MARK TRAINED</button>') +
          '</td></tr>';
      }).join('') + '</table>' +
      '<div id="rosterTrucks"><h3 class="h" style="margin-top:18px">Trucks</h3><p class="sub">Loading trucks…</p></div>';
  }
  function fillRosterCells(selector, byDriver, html) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), function (td) {
      var attr = selector.slice(1, -1);
      var id = td.getAttribute(attr);
      td.innerHTML = html(byDriver[id]);
    });
  }
  /* ONLY THE NEWEST READ PAINTS (operator-p0-operability-1). loadRoster is entered again after MARK
     TRAINED, a training result and a truck save; with the reads in flight together, an older answer
     landing after a newer one would put the old pill or the old capacity back. Each entry takes a
     number, and a response from an earlier entry draws nothing. */
  var rosterSeq = 0;
  function loadRoster() {
    var forDate = state.routeDate || todayIso();
    var seq = ++rosterSeq;
    var current = function () { return seq === rosterSeq && !!el('rosterBody'); };
    /* How long the screen took, for the geometry/perf suites: numbers about this screen and nothing
       else (no token, no customer). table_ms is when the roster became usable. */
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var timing = { started: t0, table_ms: null, phones_ms: null, staffing_ms: null, trucks_ms: null };
    var since = function () { return Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - t0); };
    window.__hsfRosterTiming = timing;
    var devP = api('/operator/driver-devices').then(function (dd) {
      state.driverDevices = (dd && dd.devices) || [];
      return state.driverDevices;
    }).catch(function () { state.driverDevices = state.driverDevices || []; return state.driverDevices; });
    var availP = api('/operator/availability?date=' + encodeURIComponent(forDate))
      .then(function (a) { return (a && a.drivers) || []; }).catch(function () { return null; });
    var trucksP = api('/operator/trucks').catch(function () { return null; });
    api('/operator/roster').then(function (d) {
      if (!current()) return;
      state.roster = d.drivers;
      var host = el('rosterBody');
      host.innerHTML = rosterTableHtml(d, forDate);
      timing.table_ms = since();
      /* A card sent him here for one driver (roster-open): that row, outlined and in view. */
      if (state.rosterFocus) {
        var rfId = state.rosterFocus;
        state.rosterFocus = null;
        Array.prototype.some.call(host.querySelectorAll('tr[data-roster-driver]'), function (tr) {
          if (tr.getAttribute('data-roster-driver') !== rfId) return false;
          tr.classList.add('row--focus');
          landOn(tr);
          return true;
        });
      }
      var byId = {};
      d.drivers.forEach(function (r) { byId[r.id] = r; });
      devP.then(function (devices) {
        if (!current()) return;
        var map = {};
        d.drivers.forEach(function (r) { map[r.id] = r; });
        fillRosterCells('[data-phones-for]', map, function (r) { return r ? rosterPhonesHtml(r, devices) : ''; });
        timing.phones_ms = since();
      });
      availP.then(function (rows) {
        if (!current()) return;
        var map = {};
        (rows || []).forEach(function (a) { map[a.driver_id] = a; });
        fillRosterCells('[data-staff-for]', map, function (a) { return rosterStaffingHtml(rows === null ? null : (a || { response: 'NOT_ASKED' })); });
        timing.staffing_ms = since();
      });
      trucksP.then(function (t) { if (!current()) return; renderTruckList(t, byId); timing.trucks_ms = since(); });
    }).catch(function (err) { if (current()) el('rosterBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  /* WHAT REAL LOADS SAID (P2R). The rule is 1 stored, 2 flagged, 3 planned on,
     and weak evidence never counts; this shows which of those a truck is at and
     why, in the words the rule itself produced. */
  function learningHtml(l) {
    if (!l) return '';
    var loads = l.loads_recorded + ' real load' + (l.loads_recorded === 1 ? '' : 's') + ' recorded' +
      (l.weak_loads ? ' (' + l.weak_loads + ' not counted as evidence about size)' : '');
    return '<div class="note-inline" data-truck-learning="1">' +
      (l.headline ? '<strong>' + esc(l.headline) + '</strong><br>' : '') +
      (l.why ? esc(l.why) + '<br>' : '') +
      '<span class="sub">' + esc(loads) + '</span></div>';
  }

  /* THE TRUCKS, ON THE SCREEN CALLED "DRIVERS & TRUCKS" (5.0H.24A, reshaped operator-p0-operability-1).

     It listed drivers and no trucks at all, then only the drivers who already had a truck row, so a
     driver with no truck on file was exactly the one with no button. Every driving driver is here
     now: what the truck IS, what HSF can plan it at and on what evidence, and one EDIT TRUCK /
     ADD TRUCK that opens the same sheet. Identity and planning capacity sit on the same card and
     are visibly different things. */
  function truckEvidenceWords(p) {
    if (!p) return 'No truck on file.';
    var note = String(p.evidence_note || '');
    if (p.capacity_evidence === 'ESTIMATED' && /^VIN-DERIVED ESTIMATED/i.test(note)) {
      return 'VIN-derived estimate — not measured. Confirm it on a real load.';
    }
    return p.strength || '';
  }
  function renderTruckList(d, rosterById) {
    var host = el('rosterTrucks');
    if (!host) return;
    if (!d) { host.innerHTML = '<h3 class="h" style="margin-top:18px">Trucks</h3><p class="err">Could not read the trucks.</p>'; return; }
    var rows = (d.drivers || []);
    var byDriver = {};
    rows.forEach(function (r) { byDriver[r.driver_id] = r; });
    /* The roster's Truck column, one line per driver. */
    fillRosterCells('[data-truck-for]', byDriver, function (r) {
      if (!r) return '<span class="pill pill--warn">NO TRUCK</span>';
      var p = r.profile;
      if (!p) return '<span class="pill pill--warn">NO TRUCK ON FILE</span>';
      var known = p.capacity_display && p.capacity_display !== 'Not set';
      return '<span class="pill ' + (known ? 'pill--ok' : 'pill--warn') + '">' +
          (known ? esc(p.capacity_display) : 'CAPACITY UNKNOWN') + '</span>' +
        (p.identity ? '<br><span class="sub">' + esc(p.identity) + '</span>' : '') +
        '<br><span class="sub">' + esc(truckEvidenceWords(p)) + '</span>';
    });
    if (!rows.length) { host.innerHTML = ''; return; }
    host.innerHTML = '<h3 class="h" style="margin-top:18px">Trucks</h3>' +
      '<p class="sub">What a truck IS and what it can safely carry are ' +
      'different facts. A truck can be fully described and still not be ' +
      'usable for planning.</p>' +
      rows.map(function (r) {
        var p = r.profile || null;
        var known = !!(p && p.capacity_display && p.capacity_display !== 'Not set');
        return '<div class="rowcard" data-truck-card="' + esc(r.driver_id) + '">' +
          '<div class="rowcard-top"><strong>' + esc(r.driver_name) + '</strong>' +
            '<span class="pill ' + (known ? 'pill--ok' : 'pill--warn') + '">' +
              (known ? esc(p.capacity_display) : (p ? 'CAPACITY NOT SET' : 'NO TRUCK ON FILE')) + '</span></div>' +
          (p && p.identity
            ? '<p class="rowcard-meta">' + esc(p.identity) + '</p>'
            : '<p class="rowcard-meta sub">No truck details on file yet.</p>') +
          (p && p.configuration
            ? '<p class="rowcard-meta sub">' + esc(p.configuration) + '</p>' : '') +
          /* The identifier already received is shown, never asked for twice; only its last six. */
          (p && p.has_vin ? '<p class="rowcard-meta sub">VIN on file (ends ' + esc(p.vin_last6 || '') + ')</p>' : '') +
          (p && p.driver_notes ? '<p class="rowcard-meta sub">' + esc(p.driver_notes) + '</p>' : '') +
          '<p class="rowcard-meta">Planning capacity: <strong>' +
            esc((p && p.capacity_display) || 'Not set') + '</strong>' +
            (p && p.capacity_basis ? ' <span class="sub">· ' + esc(p.capacity_basis) + '</span>' : '') + '</p>' +
          '<p class="rowcard-meta sub">' + esc(truckEvidenceWords(p)) + '</p>' +
          learningHtml(r.learning) +
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn ' + (known ? 'btn--quiet' : 'btn--primary') + ' btn--sm" ' +
              'data-act="fix-truck" data-id="' + esc(r.driver_id) + '">' + (p ? 'EDIT TRUCK' : 'ADD TRUCK') + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
  }

  /* CONNECTING A DRIVER'S PHONE (5.0H.14 → corrected in 5.0H.63).

     THREE CONTRADICTORY INSTRUCTIONS IN ONE PARAGRAPH, all shipped. It told
     Harlan the driver goes through Settings (they do not — the roster dropdown
     is the first screen an unpaired phone shows), that they tap THIS IS ME
     (banned copy since 5.0H.58 — choosing the name IS the act), that the phone
     pairs on the spot (true), and, in the very next sentence, that the request
     appears on TODAY for him to approve (false since 5.0H.58, and flatly
     incompatible with the sentence before it).

     The banned-copy scan that was supposed to catch exactly this only ever
     walked the DRIVER-facing files. Everything above is Operator-facing, so no
     test ever looked at it. That gap is closed in `pairing-is-one-tap`. */
  function pairDriver(driverId) {
    api('/operator/pair-requests?driver_id=' + encodeURIComponent(driverId))
      .then(function (r) {
        var connected = (r.devices || []).filter(function (d) { return d.active; });
        openInfo('Connecting a phone',
          (connected.length
            ? '<p class="sub"><strong>' + connected.length + ' phone' +
              (connected.length > 1 ? 's are' : ' is') + ' already connected.</strong></p>'
            : '<p class="sub">No phone is connected for this driver yet.</p>') +
          '<p class="sub"><strong>There is nothing for you to do.</strong> On their phone ' +
          'they open HSF and <strong>choose their own name from the list</strong>. ' +
          'That is the whole thing — choosing the name pairs the phone on the spot. ' +
          'No code, no approval, nobody waiting on you.</p>' +
          '<p class="sub">The phone then shows up beside the driver on this list, ' +
          'with a <strong>Revoke</strong> button. Revoking is immediate, and they can ' +
          'pair again the same way afterwards.</p>' +
          '<p class="sub">If their name is not on the list, they can ask to be added ' +
          'from the same screen — that one does come to you.</p>');
      })
      .catch(function (err) { toast('Could not read this driver\'s phones: ' + err.message); });
  }

  /* One clear confirmation for decisions that change who drives, what a customer
     is charged, or which phone can see a route. Deliberately not used for
     ordinary taps — a confirm on everything trains people to tap through it. */
  /* COPY A PREPARED MESSAGE TO THE CLIPBOARD (P5A, 2026-09-20).
   *
   * Written because it was ASSUMED. The first version of the review ask called a `copyText`
   * that did not exist anywhere in this file, so the button would have thrown the moment
   * anybody tapped it — and the browser suite proved only that the button was on the screen,
   * never that it did anything. Both are fixed: this exists, and the suite taps it.
   *
   * The async clipboard API is not available on every browser HSF runs on, and it rejects
   * outright when the page is not in a secure context or the tap is not trusted. So there is a
   * fallback, and if BOTH fail the person is told to copy it by hand rather than being left
   * with a button that silently did nothing. */
  /* EVERY TEXT GOES OUT FROM GOOGLE VOICE (owner-review-train-3, owner 2026-10-08: "Lyle texts from the Google Voice
     iPhone app"). A text action copies the words and opens the Google Voice app, where they are pasted and sent: HSF
     sends nothing. The app is tried by its URL scheme; when the phone cannot open it (the page is still in front a
     moment later) the Google Voice web messages page opens instead. Never the phone's own Messages app (sms:). */
  var GOOGLE_VOICE_APP = 'googlevoice://';
  var GOOGLE_VOICE_WEB = 'https://voice.google.com/u/0/messages';
  /* On a laptop's own dev server (localhost) there is no Google Voice to open and nowhere to go: the page records where it
     would go and stays, so a suite (or a person at a desk) is never navigated away from the app. */
  function gvStays() { return !!window.__hsfGvNoNav || /^(localhost|127\.0\.0\.1|\[::1\]|[^.]+\.localhost)$/.test(location.hostname); }
  function gvNavigate(url) {
    (window.__hsfGvLog = window.__hsfGvLog || []).push(url);
    if (gvStays()) return;
    try { window.location.href = url; } catch (e) { /* the copy stands */ }
  }
  function openGoogleVoice() {
    var left = false;
    var onHide = function () { if (document.visibilityState === 'hidden') left = true; };
    document.addEventListener('visibilitychange', onHide);
    gvNavigate(GOOGLE_VOICE_APP);
    setTimeout(function () {
      document.removeEventListener('visibilitychange', onHide);
      if (left) return;
      if (gvStays()) { (window.__hsfGvLog = window.__hsfGvLog || []).push(GOOGLE_VOICE_WEB); return; }
      var w = null;
      try { w = window.open(GOOGLE_VOICE_WEB, '_blank'); } catch (e) { w = null; }
      if (!w) gvNavigate(GOOGLE_VOICE_WEB);
    }, 1400);
  }
  function phoneWords(phone) {
    var d = String(phone || '').replace(/[^0-9]/g, '');
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    return d.length === 10 ? d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6) : null;
  }
  /* COPY WORDS TO THE CLIPBOARD, resolving true when they are there. Called inside a tap, so the browser allows it. */
  function copyRaw(text) {
    function viaTextarea() {
      try {
        var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed'; ta.style.left = '-9999px'; document.body.appendChild(ta); ta.select();
        var done = document.execCommand && document.execCommand('copy'); ta.remove();
        return !!done;
      } catch (e) { return false; }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return viaTextarea(); });
    }
    return Promise.resolve(viaTextarea());
  }

  /* TEXTING FROM THE OPERATOR IS TWO SMALL STEPS (owner-review-train-3 C3, 2026-10-09).

     Before: one tap copied the message and threw Lyle into Google Voice with only a short toast to say whose number to
     type, so he had to remember it. Now every TEXT opens this sheet, one thing per step, big buttons:
       STEP 1  the customer's name and number shown large, with COPY NUMBER (paste it into Google Voice's "To" box).
       STEP 2  the message, with COPY MESSAGE & OPEN GOOGLE VOICE.
     Nothing is sent and nothing is recorded here; the caller's own "I SENT IT" question follows the promise this returns
     (true once the message is copied and Google Voice has been opened, false if he cancelled).

     NO DEEP LINK, ON PURPOSE. Google documents no URL that opens a Google Voice conversation or compose box for a given
     number (the iOS app publishes no URL scheme; the web app's ?itemId=t.%2B1XXXXXXXXXX thread link has one forum report
     that it opens only conversations that already exist). Neither is guessed at, so the number is always shown and copied. */
  function textInGoogleVoice(text, phone, who, group) {
    /* GROUP (optional): one text to several people. Step 1 lists them and COPY NUMBERS copies every number, comma
       separated, for the To box; the rest of the sheet is the same. */
    var many = group && group.numbers && group.numbers.length ? group.numbers : null;
    var num = many ? many.length + (many.length === 1 ? ' number' : ' numbers') : phoneWords(phone);
    var digits = many ? many.map(function (m) { return m.digits; }).join(', ') : String(phone || '').replace(/[^0-9]/g, '');
    if (!many && digits.length === 11 && digits.charAt(0) === '1') digits = digits.slice(1);
    var name = who || 'this customer';
    return new Promise(function (resolve) {
      var old = el('gvSheet');
      if (old) { if (old._gvDone) old._gvDone(false); old.remove(); }
      var box = document.createElement('div');
      box.className = 'card float-panel gvsheet';
      box.id = 'gvSheet';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', 'Text ' + name);
      var settled = false;
      function finish(v) { if (settled) return; settled = true; box.remove(); resolve(v); }
      box._gvDone = finish;

      function stepOne() {
        box.setAttribute('data-gv-step', '1');
        box.innerHTML =
          '<p class="sub gv-step">Step 1 of 2</p>' +
          '<h2 class="gv-who">' + esc(name) + '</h2>' +
          (many ? '<ul class="gv-list" id="gvNumber">' + many.map(function (m) { return '<li><strong>' + esc(m.name) + '</strong> ' + esc(m.words) + '</li>'; }).join('') + '</ul>'
            : '<p class="gv-number" id="gvNumber">' + esc(num) + '</p>') +
          '<button type="button" class="btn btn--primary btn--big" id="gvCopyNumber">' + (many ? 'COPY NUMBERS' : 'COPY NUMBER') + '</button>' +
          '<p class="sub" id="gvNumState" hidden>' + (many ? 'Numbers copied. Paste them in the To box in Google Voice.' : 'Number copied. Paste it in the To box in Google Voice.') + '</p>' +
          '<button type="button" class="btn btn--quiet btn--big" id="gvNext">NEXT: THE MESSAGE</button>' +
          '<button type="button" class="btn btn--quiet" id="gvCancel">Cancel</button>';
        el('gvCopyNumber').addEventListener('click', function () {
          copyRaw(digits).then(function (ok) {
            var st = el('gvNumState'); if (!st) return;
            st.textContent = ok ? (many ? 'Numbers copied. Paste them in the To box in Google Voice.' : 'Number copied. Paste it in the To box in Google Voice.')
              : 'Could not copy the numbers. Type them by hand.';
            st.hidden = false;
            if (ok) {
              el('gvCopyNumber').textContent = many ? 'NUMBERS COPIED' : 'NUMBER COPIED';
              el('gvCopyNumber').className = 'btn btn--quiet btn--big';
              el('gvNext').className = 'btn btn--primary btn--big';
            }
          });
        });
        el('gvNext').addEventListener('click', stepTwo);
        el('gvCancel').addEventListener('click', function () { finish(false); });
      }

      function stepTwo() {
        box.setAttribute('data-gv-step', '2');
        box.innerHTML =
          '<p class="sub gv-step">' + (num ? 'Step 2 of 2' : 'The message') + '</p>' +
          '<h2 class="gv-who">' + esc(name) + '</h2>' +
          (num ? '<p class="gv-number gv-number--sm" id="gvNumber">' + esc(num) + '</p>' : '') +
          '<textarea id="gvMsg" class="gv-msg" rows="4" readonly="readonly">' + esc(text) + '</textarea>' +
          '<button type="button" class="btn btn--primary btn--big" id="gvCopyOpen">COPY MESSAGE &amp; OPEN GOOGLE VOICE</button>' +
          '<p class="sub" id="gvMsgState" hidden></p>' +
          (num ? '<button type="button" class="btn btn--quiet" id="gvBack">\u2039 Back to the number</button>' : '') +
          '<button type="button" class="btn btn--quiet" id="gvCancel">Cancel</button>';
        /* The box grows to its words, so the whole message can be read before it is copied. */
        var ta = el('gvMsg'); ta.style.height = 'auto'; ta.style.height = (ta.scrollHeight + 4) + 'px';
        el('gvCopyOpen').addEventListener('click', function () {
          copyRaw(text).then(function (ok) {
            if (!ok) {
              var st = el('gvMsgState');
              if (st) { st.textContent = 'Could not copy the message. Press and hold the words above to copy them, then open Google Voice.'; st.hidden = false; }
              if (el('gvMsg')) el('gvMsg').select();
              return;
            }
            toast('Copied. Paste it in Google Voice' + (num ? ' to ' + name + ', ' + num : '') + ' and send it');
            openGoogleVoice();
            stepDone();
          });
        });
        if (el('gvBack')) el('gvBack').addEventListener('click', stepOne);
        el('gvCancel').addEventListener('click', function () { finish(false); });
      }

      /* THE SHEET STAYS UP AFTER GOOGLE VOICE OPENS, with the number still on it, until he dismisses it: coming back from
         Google Voice he can read whose number to type without hunting for a toast that has gone. Opening Google Voice
         records NOTHING and never marks the text sent; DONE only closes this sheet, and the caller then asks its own
         explicit "I SENT IT". */
      function stepDone() {
        box.setAttribute('data-gv-step', 'done');
        box.innerHTML =
          '<p class="sub gv-step">Copied</p>' +
          '<h2 class="gv-who">' + esc(name) + '</h2>' +
          (num ? '<p class="gv-number" id="gvNumber">' + esc(num) + '</p>' : '') +
          '<p class="sub" id="gvDoneNote">The message is copied. Paste it in Google Voice and send it. Nothing is marked sent until you say so.</p>' +
          '<button type="button" class="btn btn--primary btn--big" id="gvDone">DONE</button>' +
          '<button type="button" class="btn btn--quiet" id="gvAgain">Copy the message again</button>';
        el('gvDone').addEventListener('click', function () { finish(true); });
        el('gvAgain').addEventListener('click', function () {
          copyRaw(text).then(function (ok) { toast(ok ? 'Copied again' : 'Could not copy it. Go back and copy it by hand.'); });
        });
      }

      document.body.appendChild(box);
      if (num) stepOne(); else stepTwo();
    });
  }
  window.__hsfTextInGoogleVoice = textInGoogleVoice;

  function copyText(text, okWords) {
    var said = okWords || 'Copied — send it yourself';
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        var done = document.execCommand && document.execCommand('copy');
        ta.remove();
        toast(done ? said : 'Could not copy it. Open the order and copy it by hand.');
      } catch (e) {
        toast('Could not copy it. Open the order and copy it by hand.');
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        function () { toast(said); }, fallback);
    }
    fallback();
  }

  function openConfirm(opts, onYes) {
    var box = document.createElement('div');
    box.className = 'card';
    /* 5.0H.2: was top:12%, which on an iPhone can land under the status bar
       and the Dynamic Island. .float-panel positions from the safe-area inset. */
    box.className += ' float-panel';
    box.innerHTML =
      '<h2>' + esc(opts.title) + '</h2>' +
      '<p>' + esc(opts.body) + '</p>' +
      (opts.detail ? '<p class="sub">' + esc(opts.detail) + '</p>' : '') +
      '<button type="button" class="btn ' + (opts.danger ? 'btn--danger' : 'btn--primary') + '" data-yes>' +
        esc(opts.confirmLabel || 'YES, DO IT') + '</button>' +
      '<button type="button" class="btn btn--quiet" data-no>Cancel</button>';
    var yes = box.querySelector('[data-yes]');
    yes.addEventListener('click', function () {
      /* Disabled the instant it is tapped: a double tap must not fire twice. */
      if (yes.disabled) return;
      yes.disabled = true;
      yes.textContent = 'Working…';
      Promise.resolve(onYes()).then(
        function () { box.remove(); },
        function () { box.remove(); }
      );
    });
    box.querySelector('[data-no]').addEventListener('click', function () { box.remove(); });
    document.body.appendChild(box);
  }

  /* Read before send, then confirm it actually went. The app never sends the
     text itself — it writes it, the Operator sends it from Messages, and only
     then does anything get logged. Confirming is a separate deliberate tap for
     exactly that reason. */
  /* One stable key per order per message type, so the same tap from TODAY and
     from ORDERS — or a retry after the response was lost — resolves to ONE
     record instead of two texts to one customer. It survives a reload because
     it is derived from the order, not generated fresh each time. */
  function messageIdempotencyKey(row) {
    /* KEYED ON THE STOP WHERE THERE IS ONE (5.0H.67). An order-level key was
       fine while every message type happened once per order. A day-before
       update happens per DELIVERY and can legitimately happen twice on one
       evening if the plan moves twice, so an order-level key would silently
       swallow the second one. */
    if (row.route_stop_id) return 'msg:' + row.route_stop_id + ':' + row.type;
    return 'ack:' + row.order_id + ':' + row.type;
  }

  /* FRIDAY IS A STACK OF TEXTS, NOT ONE TEXT (5.0H.78)
   *
   * Every due message has been a good screen since 5.0H.64: it shows the words,
   * copies them, opens Messages addressed to the right person, and records what
   * actually happened. What it has never been is a QUEUE.
   *
   * So on a Friday with four deliveries Lyle records one as sent, the sheet
   * closes, TODAY re-renders, and he has to find the next card — four times,
   * each time re-reading a screen to work out where he was. That is the exact
   * shape of work this pass exists to remove: the software knows there are
   * three more and makes the person keep count.
   *
   * The queue changes nothing about the message itself. Same sheet, same words,
   * same "HSF does not send this". It only knows what comes next.
   *
   * NO NEW BUTTON. Tapping any due message on TODAY starts the run — that
   * request already reads the whole due list, so the rest of the stack costs
   * nothing to queue, and a "DO ALL FOUR" control would be a second way to
   * start the same thing on a screen this pass is trying to shorten.
   */
  /* WHERE THE PERSON IS IN THE STACK. Only shown when there IS a stack: "1 of
     1" is a number a person has to read and learn nothing from. */
  function msgQueuePositionHtml() {
    var total = state.msgQueueTotal || 0;
    if (total < 2) return '';
    var left = (state.msgQueue || []).length;
    return '<p class="sub">Message ' + esc(String(total - left)) + ' of ' +
           esc(String(total)) + '.</p>';
  }

  /* CUSTOMER NAME REQUIRED (FIELD RELIABILITY SPRINT 1). Every customer text is addressed
     the recorded title + surname; with none, Mr./Ms. + surname for an obviously gendered first name (owner 2026-10-12),
     else the first name; when the order has no usable name the server drafts nothing and says so, and every screen that
     would have shown the draft says this instead. One sentence, so they agree. */
  function lastNameNeededWords() {
    /* Owner rule 2026-10-12: a recorded title + surname; else Mr./Ms. + surname for an obvious first name; else the first name. */
    return 'CUSTOMER NAME REQUIRED. HSF greets a customer by their recorded title and surname (or Mr./Ms. when the first name is ' +
      'obvious), otherwise by first name, and this order has no usable name. Add the name to the order, then send.';
  }

  /* THE WINDOW IN THE WORDS ON THE SCREEN (FIELD RELIABILITY SPRINT 1).
   *
   * A preview of what the server will read out of the final text when I SENT IT is tapped
   * (functions/_lib/sent-window.mjs is the authority and re-reads it; this only lets the sheet
   * show Lyle the window he is about to promise, and ask when there is none). Returns
   * { start, end } in minutes, { ambiguous: true } for two different windows, or null. A pair
   * of bare numbers with no AM/PM is not read: it could be a count of anything. */
  function msgSentWindow(text) {
    /* The same reader as the server, step for step (word boundaries, overlapping candidates, the
       fully marked range beating a bare-start tail, "between"/"from" preferred). No lookbehind:
       Safari before 16.4 cannot parse it, and a syntax error here blanks the whole app. */
    var TIME = '(12\\s*noon\\b|\\bnoon\\b|\\bmidday\\b|\\d{1,2}(?::\\d{2})?(?![\\d:])(?:\\s*[ap]\\.?\\s*m\\b\\.?)?)';
    var re = new RegExp('(\\b(?:between|from)\\s+)?' + TIME +
      '\\s*(?:\\band\\b|\\bto\\b|\\buntil\\b|\\btill\\b|-|\\u2013|\\u2014)\\s*' + TIME, 'gi');
    var notBefore = /[A-Za-z0-9:.\/$#]/;
    var read = function (raw) {
      var t = String(raw || '').toLowerCase().replace(/\s+/g, '');
      if (/^(noon|midday|12noon)$/.test(t)) return { min: 720, mer: 'pm', x: true };
      var m = t.match(/^(\d{1,2})(?::(\d{2}))?([ap])?\.?(?:m\.?)?$/);
      if (!m) return null;
      var h = Number(m[1]), mm = m[2] ? Number(m[2]) : 0;
      if (h < 1 || h > 12 || mm > 59) return null;
      if (!m[3]) return { h: h, mm: mm, x: false };
      var pm = m[3] === 'p';
      return { min: ((h % 12) + (pm ? 12 : 0)) * 60 + mm, mer: pm ? 'pm' : 'am', x: true };
    };
    var at = function (t, mer) { return ((t.h % 12) + (mer === 'pm' ? 12 : 0)) * 60 + t.mm; };
    var body = String(text || '');
    var all = [], m;
    while ((m = re.exec(body)) !== null) {
      var firstAt = m.index + (m[1] ? m[1].length : 0);
      var secondAt = m.index + m[0].length - m[3].length;
      re.lastIndex = m.index + 1;
      if (firstAt > 0 && notBefore.test(body.charAt(firstAt - 1))) continue;
      /* The customer's own busy time ("you have an appointment from 10:00 AM to 11:00 AM") is not a promise. */
      if (/\byou have (?:an appointment|something)\s*$/i.test(body.slice(0, m.index))) continue;
      var a = read(m[2]), b = read(m[3]);
      if (!a || !b || (!a.x && !b.x)) continue;
      var marked = a.x;
      if (!a.x) { var sa = at(a, b.mer); a = { min: sa < b.min ? sa : at(a, 'am') }; }
      if (!marked && a.min < 60) continue;
      if (!b.x) { var sb = at(b, a.mer); b = { min: sb > a.min ? sb : at(b, 'pm') }; }
      if (!(b.min > a.min)) continue;
      var dup = null;
      for (var i = 0; i < all.length; i++) { if (all[i].firstAt === firstAt) dup = all[i]; }
      if (dup) { dup.intro = dup.intro || !!m[1]; continue; }
      all.push({ start: a.min, end: b.min, marked: marked, intro: !!m[1], firstAt: firstAt, secondAt: secondAt });
    }
    var kept = all.filter(function (c) {
      return c.marked || !all.some(function (f) { return f.marked && f.firstAt === c.secondAt; });
    });
    var distinct = function (list) {
      var d = [];
      list.forEach(function (c) {
        if (!d.some(function (f) { return f.start === c.start && f.end === c.end; })) d.push({ start: c.start, end: c.end });
      });
      return d;
    };
    var found = distinct(kept);
    if (!found.length) return null;
    if (found.length === 1) return found[0];
    var intro = distinct(kept.filter(function (c) { return c.intro; }));
    if (intro.length === 1) return intro[0];
    return { ambiguous: true, windows: found };
  }

  /* WHY THE SHEET IS ASKING. "No time window" is false when the text has two, and Lyle would
     then look for a missing time instead of choosing between the two he wrote. */
  function msgWindowAskWords(ambiguous) {
    return ambiguous
      ? 'The text gives two different times. Which one did you promise? HSF records the one you enter here.'
      : 'The text has no time window HSF can read. HSF records the one you enter here.';
  }

  function openMessageSheet(row) {
    var existing = el('msgSheet');
    if (existing) existing.remove();

    var isAck = row.kind === 'ACKNOWLEDGMENT';
    var isUpdate = row.kind === 'DAY_BEFORE_UPDATE';
    /* The two messages that promise a window. Their I SENT IT records the window in the words. */
    /* A CANCEL NOTICE (the delivery is off) states no window, so there is none to record (owner C1). */
    var isCancel = isUpdate && row.update_kind === 'CANCEL';
    var isPromise = (row.kind === 'DAY_BEFORE' || isUpdate) && !isCancel;
    var variants = row.variants || [];

    /* THE TIME IN WORDS, from minutes past midnight. The card carries the range
       as numbers so the send can be recorded truthfully; a person reads
       "8:40 AM". */
    var clock = function (m) {
      if (m === null || m === undefined || isNaN(Number(m))) return null;
      var t = ((Math.round(Number(m)) % 1440) + 1440) % 1440;
      var h = Math.floor(t / 60), mm = t % 60;
      var ap = h >= 12 ? 'PM' : 'AM', hh = (h % 12 === 0) ? 12 : h % 12;
      return hh + ':' + (mm < 10 ? '0' : '') + mm + ' ' + ap;
    };

    var box = document.createElement('div');
    box.className = 'card float-panel';
    box.id = 'msgSheet';

    /* THE ACKNOWLEDGMENT SAYS ONE THING: WE HAVE YOUR ORDER.

       It does not schedule, confirm a Saturday, or promise a day-before text or
       an ETA — the owner rejected all of that, because each sentence is a
       commitment made before anyone has looked at the day. The requested date
       is shown to the OPERATOR as context for checking they have the right
       person. (Owner 2026-10-08: when no time is promised the draft ASKS the earliest and latest
       the day can be done, naming the day as a question; it still promises nothing.) */
    box.innerHTML =
      /* "DAY-BEFORE UPDATE" WAS WRONG FOR A FIRST MESSAGE (5.0H.67). Nothing is
         being updated — this is the first thing the customer hears about
         tomorrow, and calling it an update reads as though they already know. */
      '<h2>' + (isAck ? 'Acknowledge the order'
                      : (isUpdate ? (isCancel ? 'Tell them it is off' : 'Tell them it changed')
                                  : 'Tomorrow\u2019s delivery')) + '</h2>' +
      msgQueuePositionHtml() +

      /* WHAT CHANGED, ABOVE THE MESSAGE (5.0H.67). Harlan should never have to
         hold two screens in his head to see why this customer needs a second
         text. */
      (isUpdate && row.change_summary
        ? '<div class="note-inline"><strong>WHAT CHANGED</strong><br>' +
            esc(row.change_summary) +
            (row.told_range_start_min !== null && row.told_range_start_min !== undefined
              ? '<br><span class="sub">They were told ' +
                esc(row.told_driver_first_name || 'a driver') + ', between ' +
                esc(clock(row.told_range_start_min)) + ' and ' +
                esc(clock(row.told_range_end_min)) + '.</span>'
              : '') +
          '</div>'
        : '') +

      /* THE FRIDAY MESSAGE IS ABOUT A SPECIFIC DRIVER AT A SPECIFIC TIME, so
         the sheet shows both before the words. */
      (!isAck && row.driver_first_name
        ? '<div class="ackto">' +
            '<div><span class="sub">Driver</span><br><strong>' +
              esc(row.driver_first_name) + '</strong></div>' +
            (clock(row.range_start_min)
              ? '<div><span class="sub">We are telling them</span><br><strong>' +
                /* Each time on one line, so large text wraps at the dash and never inside "2:00 PM". */
                '<span style="white-space:nowrap">' + esc(clock(row.range_start_min)) + '</span> – ' +
                '<span style="white-space:nowrap">' + esc(clock(row.range_end_min)) + '</span>' +
                '</strong></div>'
              : '') +
            /* THEIR OWN WINDOW, BESIDE THE ONE WE GIVE THEM (CUSTOMER PROMISE 2), so Lyle can see
               the promise is the widest honest part of what they told us, not a planner minute. */
            (clock(row.customer_window_start_min)
              ? '<div><span class="sub">Their window</span><br><strong>' +
                '<span style="white-space:nowrap">' + esc(clock(row.customer_window_start_min)) + '</span> – ' +
                '<span style="white-space:nowrap">' + esc(clock(row.customer_window_end_min)) + '</span>' +
                '</strong></div>'
              : '') +
          '</div>'
        : '') +

      /* A CARD THAT CANNOT STATE A TRUTHFUL TIME SAYS SO INSTEAD OF GUESSING. */
      (row.needs_review
        ? '<div class="note-inline note-inline--warn"><strong>THIS ONE NEEDS YOU</strong><br>' +
            esc(row.review_reason || row.recommended_action || '') + '</div>'
        : '') +

      /* A CONFIRMATION THAT ALSO DOES SOMETHING ABOUT THE DRIVE (owner 2026-10-12). For a far order the text tells them the
         long-distance fee, so there is no separate fee text; for an address nobody could measure it asks them to confirm
         it, and the fee follows once it can be measured. Said above the draft so Lyle knows what sending it records. */
      (isAck && row.ack_fee && row.ack_fee.kind === 'FEE'
        ? '<div class="note-inline" data-ack-fee="FEE"><strong>THIS TEXT ALSO TELLS THEM THE LONG-DISTANCE FEE: ' +
            esc(feeWordsClient(row.ack_fee.fee_cents)) +
            (row.ack_fee.total_cents !== null && row.ack_fee.total_cents !== undefined
              ? ' (total ' + esc(feeWordsClient(row.ack_fee.total_cents)) + ')' : '') + '</strong><br>' +
            esc(row.ack_fee.minutes ? row.ack_fee.minutes + ' min one way' : 'Outside the normal area') +
            (row.ack_fee.trips > 1 ? ' \u00b7 ' + row.ack_fee.trips + ' trips' : '') +
            '. I SENT THIS TEXT also records the fee as texted. There is no separate fee text for this order.</div>'
        : '') +
      (isAck && row.ack_fee && row.ack_fee.kind === 'ADDRESS'
        ? '<div class="note-inline note-inline--warn" data-ack-fee="ADDRESS"><strong>THIS TEXT ASKS THEM TO CONFIRM THEIR ADDRESS</strong><br>' +
            'HSF could not measure the drive to it, so the fee cannot be worked out yet. It follows once the address is confirmed and measured.</div>'
        : '') +
      (isAck
        ? '<div class="note-inline"><strong>SUGGESTED DRAFT</strong><br>' +
            'CHECK THE CUSTOMER, ORDER, AND WORDING BEFORE SENDING.</div>' +
          '<div class="ackto">' +
            '<div><span class="sub">To</span><br><strong>' + esc(row.phone || '—') + '</strong></div>' +
            '<div><span class="sub">Customer</span><br><strong>' + esc(row.customer_name) + '</strong></div>' +
            '<div><span class="sub">Order</span><br><strong>' +
              esc([row.package, row.service].filter(Boolean).join(' · ') || '—') + '</strong></div>' +
            (row.delivery_date
              ? '<div><span class="sub">They asked for</span><br><strong>' +
                esc(row.delivery_date) + '</strong></div>'
              : '') +
          '</div>' +
          ''
        : '<p class="sub">' + esc(row.customer_name) +
            (row.delivery_date ? ' · delivery ' + esc(row.delivery_date) : '') +
            (row.window ? ' · ' + esc(row.window) : '') +
            ' · <strong>' + esc(row.due_status) + '</strong></p>' +
          '<p class="note-inline"><strong>Read it before you send it.</strong> ' +
            'Edit anything that is not right for this customer.</p>') +

      /* TALL ENOUGH TO READ THE WHOLE THING (5.0H.67). At six rows the Friday
         message clipped its own last line, and the screen directly above it
         says "Read it before you send it." A person cannot check a sentence
         they have to scroll a textarea to see. */
      '<textarea id="msgText" rows="9" style="width:100%;font:inherit;padding:10px">' +
        esc(variants.length ? variants[0].text : (row.suggested_text || '')) + '</textarea>' +

      /* THE WINDOW THEY ARE BEING GIVEN, READ FROM THE WORDS ABOVE (FIELD RELIABILITY SPRINT 1).
         Edit the time in the text and this follows it: I SENT IT records the window in the
         words, never the one the plan suggested. When the words state none, Lyle says which
         window he gave them, and that is what is recorded. */
      (isPromise
        ? '<div id="msgWin">' +
            '<p class="sub" id="msgWinRead"></p>' +
            '<div id="msgWinAsk" hidden>' +
              '<p class="note-inline note-inline--warn"><strong>WHICH WINDOW DID YOU GIVE THEM?</strong><br>' +
                '<span id="msgWinAskWhy">' + esc(msgWindowAskWords(false)) + '</span></p>' +
              /* Not an .ackto block: those are the facts above, and a layout check reads them. */
              '<div class="msgwin-times" style="display:flex;flex-wrap:wrap;gap:0.75rem">' +
                '<div><label class="sub" for="msgWinStart">From</label><br>' +
                  '<input type="time" id="msgWinStart"></div>' +
                '<div><label class="sub" for="msgWinEnd">To</label><br>' +
                  '<input type="time" id="msgWinEnd"></div>' +
              '</div>' +
            '</div>' +
          '</div>'
        : '') +

      /* TEXT CUSTOMER (5.0H.64). The same discipline the Driver app uses:
         COPY FIRST, then open Messages addressed to the customer, with no body
         in the URL. `sms:` carries a recipient and not a body — `?body=` is an
         undocumented trick that silently drops the text on some iOS versions,
         and a message that arrives empty is worse than one that never opened.
         If the copy fails, Messages is not opened at all.

         Only offered when there is a number to open. */
      (row.phone_ok
        ? '<button type="button" class="btn btn--primary btn--big" id="msgText2">' +
            'TEXT CUSTOMER</button>' +
          '<p class="sub">Shows the number, then the message, then opens Google Voice. Paste both and send.</p>'
        : (row.phone === null || row.phone === undefined ? ''
            : '<p class="note-inline">There is no usable phone number on this ' +
              'order, so HSF cannot open Messages. Copy the text and send it ' +
              'however you reach them.</p>')) +
      '<button type="button" class="btn ' + (row.phone_ok ? 'btn--quiet' : 'btn--primary btn--big') +
        '" id="msgCopy">COPY TEXT</button>' +
      '<p class="sub"><strong>HSF does not send this.</strong> Send it yourself from Google Voice, ' +
        'then tap below to record that you did.</p>' +
      '<button type="button" class="btn btn--ok btn--big" id="msgSent">' +
        (isAck ? 'I SENT THIS TEXT' : 'I SENT IT') + '</button>' +
      '<p class="sub" id="msgState" hidden></p>' +
      '<button type="button" class="btn btn--quiet" id="msgClose">Not now</button>';
    document.body.appendChild(box);

    /* "HH:MM" from a time input, in minutes */
    var fromHHMM = function (v) {
      var m = String(v || '').match(/^(\d{1,2}):(\d{2})$/);
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    /* THE WINDOW I SENT IT WILL RECORD, or null when Lyle still has to say. */
    var msgWindowNow = function () {
      var w = msgSentWindow(el('msgText').value);
      if (w && !w.ambiguous) return { start: w.start, end: w.end, confirmed: false };
      var a = fromHHMM(el('msgWinStart') && el('msgWinStart').value);
      var b = fromHHMM(el('msgWinEnd') && el('msgWinEnd').value);
      if (a !== null && b !== null && b > a) return { start: a, end: b, confirmed: true };
      return null;
    };
    var showWindow = function () {
      if (!isPromise) return;
      var w = msgSentWindow(el('msgText').value);
      var read = el('msgWinRead'), ask = el('msgWinAsk');
      if (w && !w.ambiguous) {
        var differs = row.range_start_min !== null && row.range_start_min !== undefined &&
          (w.start !== Number(row.range_start_min) || w.end !== Number(row.range_end_min));
        read.innerHTML = '<strong>Window in this text:</strong> ' +
          '<span style="white-space:nowrap">' + esc(clock(w.start)) + '</span> \u2013 ' +
          '<span style="white-space:nowrap">' + esc(clock(w.end)) + '</span>' +
          (differs ? '<br>Not the ' + esc(clock(row.range_start_min)) + ' \u2013 ' +
            esc(clock(row.range_end_min)) + ' the plan suggested. HSF records the one in the text.' : '');
        read.hidden = false;
        ask.hidden = true;
      } else {
        if (el('msgWinAskWhy')) el('msgWinAskWhy').textContent = msgWindowAskWords(!!(w && w.ambiguous));
        read.hidden = true;
        ask.hidden = false;
      }
    };
    if (isPromise) {
      el('msgText').addEventListener('input', showWindow);
      showWindow();
    }

    var textBtn = el('msgText2');
    if (textBtn) {
      textBtn.addEventListener('click', function () {
        var text = el('msgText').value;
        var digits = String(row.phone || '').replace(/\D/g, '');
        if (digits.length === 11 && digits.charAt(0) === '1') digits = digits.slice(1);
        if (digits.length < 10) { toast('No usable number on this order'); return; }
        /* THE COPY HAPPENS FIRST, and Google Voice opens only if it worked: an addressed blank message the sender has
           to retype from memory is exactly the trap copy-first exists to avoid. */
        if (navigator.clipboard && navigator.clipboard.writeText) {
          textInGoogleVoice(text, digits, row.customer_name || row.customer_first_name || null);
          return;
        }
        el('msgText').select();
        toast('Copy the text first, then tap TEXT CUSTOMER again.');
      });
    }

    el('msgCopy').addEventListener('click', function () {
      var text = el('msgText').value;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(
            function () { toast('Copied — send it from Messages'); },
            function () { el('msgText').select(); }
          );
          return;
        }
      } catch (e) { /* fall through */ }
      el('msgText').select();
    });

    var sent = el('msgSent');
    var stateLine = el('msgState');
    sent.addEventListener('click', function () {
      if (sent.disabled) return;
      /* NO WINDOW, NO RECORD. A day-before text whose words state no window is recorded only
         once Lyle has said which window he gave them; the plan's range is never recorded on
         its own say-so. */
      var win = isPromise ? msgWindowNow() : null;
      if (isPromise && !win) {
        showWindow();
        toast('Say which window you gave them first');
        return;
      }
      sent.disabled = true;
      sent.textContent = 'RECORDING…';

      api('/operator/messages-due', {
        method: 'POST',
        body: {
          order_id: row.order_id, type: row.type,
          route_stop_id: row.route_stop_id || null,
          body_text: el('msgText').value,
          /* THE WINDOW THE CUSTOMER WAS ACTUALLY GIVEN (FIELD RELIABILITY SPRINT 1): the one in
             the words, or the one Lyle entered when the words state none. The server re-reads
             the words and they win; `range_confirmed` is true only for a window Lyle typed. */
          range_start_min: win ? win.start : null,
          range_end_min: win ? win.end : null,
          range_confirmed: !!(win && win.confirmed),
          idempotency_key: messageIdempotencyKey(row)
        }
      }).then(function (res) {
        /* The evidence is SHOWN, not toasted away. A toast that vanishes is not
           a record — and the card disappearing could equally mean the request
           failed and the list re-rendered. */
        if (stateLine && res.sent_display) {
          stateLine.textContent = res.sent_display;
          stateLine.hidden = false;
        }
        if (stateLine && res.fee_quote && res.fee_quote.recorded) {
          stateLine.textContent = (stateLine.textContent ? stateLine.textContent + ' ' : '') +
            'The ' + feeWordsClient(res.fee_quote.quoted_fee_cents) + ' fee is recorded as texted. Waiting on their answer.';
          stateLine.hidden = false;
        }
        if (stateLine && res.fee_quote && res.fee_quote.recorded === false && res.fee_quote.reason) {
          stateLine.textContent = (stateLine.textContent ? stateLine.textContent + ' ' : '') + res.fee_quote.reason;
          stateLine.hidden = false;
        }
        if (stateLine && res.window) {
          stateLine.textContent = 'Recorded: they were told ' + clock(res.window.start_min) +
            ' \u2013 ' + clock(res.window.end_min) + '.';
          stateLine.hidden = false;
        }
        sent.textContent = res.already ? 'ALREADY RECORDED' : 'RECORDED';
        /* SHARED TRUTH (customer-messaging-1): the other owner's send reads as theirs. */
        toast(res.already ? 'Already recorded as sent' + (res.by ? ' by ' + msgqWho(res.by) : '') : 'Recorded as sent');
        /* Re-render the screen the person is actually on. This used to call
           renderToday() unconditionally, which threw an Operator who acknowledged
           from ORDERS back to the home screen and hid the evidence they had just
           created. */
        /* STRAIGHT ON TO THE NEXT ONE. Closing to TODAY after each send is
           what made a Friday of four texts into four separate searches. */
        setTimeout(function () {
          box.remove();
          var next = (state.msgQueue || []).shift();
          if (next) { openMessageSheet(next); return; }
          if (state.msgQueueTotal > 1) toast('That was the last one');
          state.msgQueueTotal = 0;
          render();
        }, 900);
      }).catch(function (err) {
        /* THE SERVER COULD NOT READ A WINDOW IN THE WORDS. Nothing was recorded; ask. */
        if (err && err.payload && err.payload.error && err.payload.error.window_needed) {
          sent.disabled = false;
          sent.textContent = 'I SENT IT';
          if (el('msgWinAskWhy')) {
            var two = err.payload.error.windows && err.payload.error.windows.length > 1;
            el('msgWinAskWhy').textContent = msgWindowAskWords(!!two);
          }
          if (el('msgWinAsk')) { el('msgWinAsk').hidden = false; }
          if (el('msgWinRead')) { el('msgWinRead').hidden = true; }
          toast(err.message);
          return;
        }
        /* THE RESPONSE MAY HAVE BEEN LOST AFTER THE SERVER COMMITTED.

           Re-offering the button here could produce a second text to the same
           customer. So the state is reconciled from the server before deciding
           what to show. */
        api('/operator/orders/' + row.order_id + '/acknowledge', {
          method: 'POST', body: { preview: true }
        }).then(function (check) {
          if (check.card && check.card.sent) {
            sent.textContent = 'ALREADY RECORDED';
            if (stateLine) {
              stateLine.textContent = 'SENT — recorded before the connection dropped.';
              stateLine.hidden = false;
            }
            /* Same rule as the success path: the person stays on the screen
               they were using. The evidence line renders there — on ORDERS as
               much as on TODAY. */
            setTimeout(function () { box.remove(); render(); }, 1200);
          } else {
            sent.disabled = false;
            sent.textContent = isAck ? 'I SENT THIS TEXT' : 'I SENT IT';
            toast('Not recorded: ' + err.message + ' — try again.');
          }
        }).catch(function () {
          sent.disabled = false;
          sent.textContent = isAck ? 'I SENT THIS TEXT' : 'I SENT IT';
          /* The reply was lost and the check failed too: the text may well be recorded (B4). */
          toast('HSF could not confirm whether that was recorded. Open the order and look before tapping again.');
        });
      });
    });

    /* NOT NOW ENDS THE RUN. Keeping the queue alive would mean the next
       message opened from somewhere else says "3 of 4" about a stack that was
       abandoned twenty minutes ago. */
    el('msgClose').addEventListener('click', function () {
      state.msgQueue = []; state.msgQueueTotal = 0;
      box.remove();
    });
  }

  /* 5.0G — one sheet component, and the end of browser prompt().

     `prompt()` cannot be styled, cannot be cancelled safely on iOS, drops what
     you typed if the page re-renders, and looks like a browser error rather
     than part of the app. Every core edit now goes through this instead. */
  /* CLOSE THE OPEN SHEET.

     `assignTo` has called this since 5.0H.15 and it was never defined. Tapping
     a driver's name therefore threw a ReferenceError before the request was
     made, so the two-tap assignment — the headline feature of that pass — did
     nothing at all in the real UI. Every test that "proved" it called
     /api/operator/assign directly, which is the exact failure this project
     already named twice: an API endpoint with tests is not a delivered
     workflow. Found in 5.0H.19 while wiring the ranked driver list into the
     same sheet.

     Safe to call when nothing is open. */
  function closeSheet() {
    state.sheetFor = null;
    var existing = document.getElementById('opSheet');
    if (existing) existing.remove();
  }

  /* THE SHEET FITS WHAT THE PERSON CAN ACTUALLY SEE (FR1, 2026-09-25).

     Field report: the order/package sheet on a phone moved sideways, would not
     scroll cleanly to either end, felt trapped, and SAVE sat on the fields.
     The CSS half is in operator.css section 10; this is the half CSS cannot do.

     1. THE PAGE BEHIND IS LOCKED while any sheet is in the document. A
        MutationObserver keeps html.sheet-lock in step with the DOM, so every
        way a sheet is removed (Cancel, backdrop tap, closeSheet, a caller's own
        .remove()) releases the page, and the scroll position is untouched.
     2. THE BACKDROP IS SIZED TO THE VISUAL VIEWPORT. On iOS the keyboard does
        not resize the layout viewport, and dvh ignores it; a bottom sheet then
        sits partly under the keys and every drag fights the page's own pan.
        visualViewport is the part above the keyboard.
     3. THE ACTION BAR IS PINNED ONLY WHEN IT IS SMALL. Its measured height is
        handed to CSS as the scroll container's scroll-padding, so focus and
        scrollIntoView stop above it; when it would take more than a quarter
        of the sheet (large text, keyboard open) it flows after the last field.
     4. A FOCUSED FIELD IS CHECKED AFTER THE KEYBOARD HAS SETTLED, because iOS
        scrolls the visual viewport rather than the sheet on focus. */
  var SHEET_BAR_MAX_SHARE = 0.25;
  function fitSheet(back) {
    back = back || document.getElementById('opSheet');
    if (!back || !back.isConnected) return;
    var vv = window.visualViewport;
    var useVV = vv && Math.abs((vv.scale || 1) - 1) < 0.01;
    var h = useVV ? vv.height : window.innerHeight;
    back.style.top = (useVV ? vv.offsetTop : 0) + 'px';
    back.style.bottom = 'auto';
    back.style.height = h + 'px';
    back.style.setProperty('--sheet-vvh', h + 'px');
    var sheet = back.querySelector('.sheet');
    var bar = sheet && sheet.querySelector('.sheet-actions');
    if (!sheet || !bar) return;
    if (bar.classList.contains('sheet-actions--static')) {
      sheet.style.setProperty('--sheet-bar-h', '0px');
      return;
    }
    var flow = bar.offsetHeight > sheet.clientHeight * SHEET_BAR_MAX_SHARE;
    sheet.classList.toggle('sheet--flow', flow);
    /* A sticky bar rests on the sheet's bottom PADDING edge, not its border, so
       the reserve is the bar plus that padding (the home-indicator inset). */
    var reserve = bar.offsetHeight + (parseFloat(getComputedStyle(sheet).paddingBottom) || 0);
    sheet.style.setProperty('--sheet-bar-h', flow ? '0px' : Math.ceil(reserve) + 'px');
  }
  function keepFocusedClear(back) {
    var sheet = back && back.querySelector('.sheet');
    var c = document.activeElement;
    if (!sheet || !c || !sheet.contains(c) || !/^(INPUT|SELECT|TEXTAREA)$/.test(c.tagName)) return;
    var bar = sheet.querySelector('.sheet-actions');
    var sr = sheet.getBoundingClientRect(), r = c.getBoundingClientRect();
    var floor = sr.bottom;
    if (bar && getComputedStyle(bar).position === 'sticky') floor = Math.min(floor, bar.getBoundingClientRect().top);
    var gap = 12;
    if (r.bottom > floor - gap) sheet.scrollTop += r.bottom - floor + gap;
    else if (r.top < sr.top + gap) sheet.scrollTop -= sr.top + gap - r.top;
  }
  (function watchSheets() {
    var wasOpen = false;
    var sync = function () {
      document.documentElement.classList.toggle('sheet-lock', !!document.querySelector('body > .sheet-backdrop'));
      /* A SHEET OR PANEL CLOSED: TODAY re-reads if anything was saved while it was open (DP1). */
      var open = overlayOpen();
      if (wasOpen && !open) setTimeout(maybeRefreshToday, 0);
      wasOpen = open;
    };
    if (window.MutationObserver) new MutationObserver(sync).observe(document.body, { childList: true });
    var refit = function () { fitSheet(); };
    window.addEventListener('resize', refit);
    window.addEventListener('orientationchange', refit);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', refit);
      window.visualViewport.addEventListener('scroll', refit);
    }
  })();

  /* ---------- THE DRIVER GROUP TEXT AND LYLE'S TEXT (day-packet-1; owner-review-train-3) ----------

     Two drafts, built by the server from the plan AS SENT (day-packet.mjs) and stored when APPROVE & SEND
     succeeded. HSF sends nothing. COPY puts the words on the clipboard and says nothing to the server; only
     I SENT IT records that a person sent them (who, when, exactly what). When the plan changes after a text
     was sent, the sent record stays, the card says STALE, NEW PLAN, and a new draft is NOT SENT. What the
     plan does not hold is left out of the draft and marked "(not in the plan yet)": that text cannot be
     recorded as sent until the marker is gone. The text on screen is the person's to edit; what they edit is
     what I SENT IT records. */
  var DP_GAP = '(not in the plan yet)';
  var DP_KINDS = ['DRIVER_GROUP', 'LYLE'];
  function dpClock(iso) { var t = nowClock(iso); return t || ''; }
  function openDayPacket(date) {
    state.dayPacketDate = date;
    return api('/operator/day-packet?date=' + encodeURIComponent(date)).then(function (d) {
      var keep = state.dayPacket && state.dayPacket.date === date ? state.dayPacket.edits : {};
      state.dayPacket = { date: date, data: d, edits: keep };
      var b = el('dpBody');
      if (b) b.innerHTML = dayPacketHtml(state.dayPacket); else
        openSheet({ title: 'Driver & Lyle texts', subtitle: satDateWords(date) + ' · drafts only, HSF sends nothing', okLabel: null, cancelLabel: 'Done',
          staticActions: true, body: '<div id="dpBody">' + dayPacketHtml(state.dayPacket) + '</div>' });
      /* A draft that exists only on this screen is stored now (the server also stored it at APPROVE & SEND). */
      var unstored = d.status === 'CURRENT' && DP_KINDS.some(function (k) { var p = d.packets[k]; return p && p.draft && !p.draft.persisted; });
      if (unstored) {
        api('/operator/day-packet', { method: 'POST', body: { action: 'GENERATE', date: date } }).then(adoptDayPacket).catch(function () { /* the draft still shows */ });
      }
    }).catch(function (e) { toast((e && e.message) || 'Could not build the texts.'); });
  }
  function adoptDayPacket(d) {
    var dp = state.dayPacket;
    if (!dp || dp.date !== d.date) return;
    dp.data = d;
    var b = el('dpBody');
    if (b) b.innerHTML = dayPacketHtml(dp);
    if (state.screen === 'today' || state.screen === 'routes') { try { refreshAfterPacket(); } catch (e) { /* cosmetic */ } }
  }
  function refreshAfterPacket() { if (state.screen === 'today') renderToday(); }
  /* What the person typed into a draft survives a repaint, as long as the draft's words are still the day's. */
  function saveDpEdits() {
    var dp = state.dayPacket; if (!dp) return;
    DP_KINDS.forEach(function (k) {
      var ta = el('dp_text_' + k); var p = dp.data.packets[k];
      if (ta && p && p.draft && ta.value !== p.draft.text) dp.edits[k] = { fp: p.draft.fingerprint, text: ta.value };
    });
  }
  function dpTextFor(dp, kind) {
    var p = dp.data.packets[kind]; var e = dp.edits[kind];
    return p && p.draft && e && e.fp === p.draft.fingerprint ? e.text : (p && p.draft ? p.draft.text : '');
  }
  function dpStateHtml(p) {
    var cls = p.state === 'SENT' ? 'dp-pill--ok' : (p.state === 'NOT_SENT' ? 'dp-pill--quiet' : 'dp-pill--bad');
    return '<span class="dp-pill ' + cls + '" data-dp-pill="' + esc(p.state) + '">' + esc(p.state_words) + '</span>';
  }
  function dpWhoWhen(sent) {
    return 'by ' + esc(String(sent.sent_by || 'someone').replace(/^OPERATOR$/, 'Lyle').replace(/^BRAY$/, 'Bray')) +
      (sent.sent_at ? ' at ' + esc(dpClock(sent.sent_at)) : '');
  }
  function dayPacketHtml(dp) {
    var d = dp.data;
    if (d.status === 'NO_ROUTES') return '<p class="sub" data-dp-status="NO_ROUTES">' + esc(d.says || '') + '</p>';
    var head;
    if (d.status === 'PLAN_CHANGED') {
      head = '<div class="dp-status dp-status--bad" data-dp-status="PLAN_CHANGED"><strong>PLAN CHANGED, NOT SENT YET</strong> ' + esc(d.says || '') +
        (d.changes && d.changes.length ? '<br>' + esc(d.changes.slice(0, 3).join(' ')) : '') + '</div>';
    } else {
      head = '<div class="dp-status" data-dp-status="CURRENT">Drafted from plan ' + esc(String(d.plan_version == null ? '?' : d.plan_version)) + ' as sent.' +
        (d.times_are_estimates ? ' Times are estimates: the stop order was not checked against a map.' : '') + '</div>';
    }
    var firstOpen = DP_KINDS.filter(function (k) { var p = d.packets[k]; return p && p.state !== 'SENT' && p.draft; })[0];
    var cards = DP_KINDS.map(function (k) {
      var p = d.packets[k]; if (!p) return '';
      var body;
      if (p.state === 'PLAN_CHANGING') {
        body = '<p class="sub">No draft until the updated routes are sent.</p>' +
          (p.previous_sent ? '<details class="dp-old"><summary>What was sent ' + dpWhoWhen(p.previous_sent) + ' (old plan)</summary><pre class="dp-text dp-text--old">' + esc(p.previous_sent.text) + '</pre></details>' : '');
      } else if (p.state === 'SENT') {
        body = '<p class="sub" data-dp-sent>Sent ' + dpWhoWhen(p.sent) + ' for plan ' + esc(String(p.sent.plan_version == null ? '?' : p.sent.plan_version)) + '.</p>' +
          '<pre class="dp-text dp-text--sent" data-dp-sent-text>' + esc(p.sent.text) + '</pre>' +
          '<div class="dp-actions"><button type="button" class="btn btn--quiet btn--sm" data-act="dp-copy" data-kind="' + k + '" data-sent="1">COPY</button></div>';
      } else {
        var gaps = (dpTextFor(dp, k).split(DP_GAP).length - 1);
        body = (p.state === 'STALE_NEW_PLAN'
            ? '<p class="dp-stale" data-dp-stale><strong>STALE, NEW PLAN.</strong> ' + (p.previous_sent
                ? 'The text sent ' + dpWhoWhen(p.previous_sent) + ' is for an older plan. Do not rely on it. This is the new draft, and it is NOT SENT.' : '') + '</p>' +
              (p.previous_sent ? '<details class="dp-old"><summary>What was sent</summary><pre class="dp-text dp-text--old">' + esc(p.previous_sent.text) + '</pre></details>' : '')
            : '<p class="sub" data-dp-meta>' + (p.draft.generated_at ? 'Drafted ' + esc(dpClock(p.draft.generated_at)) + ' from plan ' : 'Drafted now from plan ') +
              esc(String(p.draft.plan_version == null ? '?' : p.draft.plan_version)) + '. Not sent.</p>') +
          (gaps ? '<p class="dp-gap" data-dp-gaps="' + gaps + '"><strong>' + gaps + (gaps === 1 ? ' thing is' : ' things are') + ' ' + esc(DP_GAP) +
            '.</strong> Fix the plan, or take that part out of the text, before you send it.</p>' : '') +
          '<textarea class="dp-text dp-edit" id="dp_text_' + k + '" rows="10" aria-label="' + esc(p.words) + '">' + esc(dpTextFor(dp, k)) + '</textarea>' +
          '<div class="dp-actions">' +
            '<button type="button" class="btn btn--quiet btn--sm" data-act="dp-copy" data-id="' + k + '" data-kind="' + k + '">COPY</button>' +
            '<button type="button" class="btn ' + (k === firstOpen ? 'btn--primary' : 'btn--quiet') + '" data-act="dp-sent" data-id="' + k + '" data-kind="' + k +
              '" data-fp="' + esc(p.draft.fingerprint) + '">I SENT IT</button>' +
          '</div>';
      }
      return '<section class="dp-card" data-dp-card="' + k + '" data-dp-state="' + esc(p.state) + '">' +
        '<h3>' + esc(p.words) + ' ' + dpStateHtml(p) + '</h3>' + body + '</section>';
    }).join('');
    var gearRows = (d.drivers || []).map(function (x) {
      var e = x.equipment || {};
      var line = esc(x.first_name) + ': at the barn ' + esc(x.barn_at || DP_GAP) + ', out ' + esc(x.out_at || DP_GAP);
      var tg = function (item, on, label) {
        return '<button type="button" class="btn btn--sm ' + (on ? 'btn--dark' : 'btn--quiet') + ' dp-toggle" data-act="dp-equip" data-driver="' + esc(x.driver_id) +
          '" data-id="' + esc(x.driver_id) + ':' + item + '" data-item="' + item + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + label + '</button>';
      };
      return '<div class="dp-gear" data-dp-driver="' + esc(x.driver_id) + '">' +
        '<p class="dp-gear-line">' + line + '</p>' +
        (x.blockers || []).map(function (b) { return '<p class="dp-blocker" data-dp-blocker="' + esc(b.label) + '"><strong>' + esc(b.label) + '</strong> ' + esc(b.operator || '') + '</p>'; }).join('') +
        '<div class="dp-gear-tools">' + tg('wheelbarrow', !!e.hsf_wheelbarrow, 'HSF WHEELBARROW') + tg('strap', !!e.hsf_strap, 'HSF STRAP') + '</div>' +
        ((e.hsf_wheelbarrow || e.hsf_strap)
          ? '<input type="text" class="dp-note" id="dp_note_' + esc(x.driver_id) + '" maxlength="120" placeholder="Why (optional)" value="' + esc(e.note || '') + '" data-act-change="dp-equip-note" data-driver="' + esc(x.driver_id) + '" aria-label="Note for ' + esc(x.first_name) + '">' : '') +
        '</div>';
    }).join('');
    var gear = '<details class="dp-more" data-dp-gear' + ((d.drivers || []).some(function (x) { return x.equipment; }) ? ' open' : '') + '><summary>HSF GEAR TODAY, AND WEATHER</summary>' +
      '<p class="sub">Drivers bring their own wheelbarrow and strap. Turn one on only for a driver using HSF’s on this date.</p>' + gearRows +
      '<label class="field"><span>Weather line (optional, goes at the end of both texts)</span>' +
        '<input type="text" id="dp_weather" maxlength="160" value="' + esc(d.weather_line || '') + '" placeholder="e.g. Rain after 2 PM, bring dark gear"></label>' +
      '<button type="button" class="btn btn--quiet btn--sm" data-act="dp-weather">SAVE WEATHER LINE</button></details>';
    return head + cards + gear;
  }
  function copyDayPacket(kind, btn) {
    var dp = state.dayPacket; if (!dp) return;
    var ta = el('dp_text_' + kind);
    var p = dp.data.packets[kind];
    var text = ta ? ta.value : (p && p.sent ? p.sent.text : '');
    if (!text) return;
    /* COPY is not SENT: nothing is recorded. */
    copyText(text, 'Copied. Paste it into your own text, send it, then tap I SENT IT.');
    if (btn) btn.textContent = 'COPIED';
  }
  function sendDayPacket(kind, btn) {
    var dp = state.dayPacket; if (!dp) return;
    var ta = el('dp_text_' + kind);
    var text = ta ? ta.value : '';
    if (text.indexOf(DP_GAP) !== -1) { toast('This still says ' + DP_GAP + '. Fix that part of the text first.'); return; }
    if (btn) btn.disabled = true;
    api('/operator/day-packet', { method: 'POST', body: { action: 'SENT', date: dp.date, kind: kind, fingerprint: btn.getAttribute('data-fp'), text: text } })
      .then(function () {
        delete dp.edits[kind];
        toast('Recorded: you sent the ' + (kind === 'LYLE' ? 'Lyle' : 'driver group') + ' text.');
        return api('/operator/day-packet?date=' + encodeURIComponent(dp.date)).then(adoptDayPacket);
      }).catch(function (err) {
        if (btn) btn.disabled = false;
        toast((err && err.message) || 'That was not recorded.');
        api('/operator/day-packet?date=' + encodeURIComponent(dp.date)).then(adoptDayPacket).catch(function () { /* as it was */ });
      });
  }
  function toggleDpEquipment(driverId, item, btn) {
    var dp = state.dayPacket; if (!dp) return;
    var x = (dp.data.drivers || []).filter(function (r) { return r.driver_id === driverId; })[0] || {};
    var e = x.equipment || {};
    var wb = item === 'wheelbarrow' ? !e.hsf_wheelbarrow : !!e.hsf_wheelbarrow;
    var st = item === 'strap' ? !e.hsf_strap : !!e.hsf_strap;
    saveDpEdits();
    api('/operator/day-packet', { method: 'POST', body: { action: 'EQUIPMENT', date: dp.date, driver_id: driverId, hsf_wheelbarrow: wb, hsf_strap: st, note: e.note || null } })
      .then(adoptDayPacket).catch(function (err) { toast((err && err.message) || 'Could not save that.'); });
  }
  function saveDpEquipmentNote(driverId, input) {
    var dp = state.dayPacket; if (!dp) return;
    var x = (dp.data.drivers || []).filter(function (r) { return r.driver_id === driverId; })[0] || {};
    var e = x.equipment || {};
    if (String(e.note || '') === String(input.value || '').trim()) return;
    saveDpEdits();
    api('/operator/day-packet', { method: 'POST', body: { action: 'EQUIPMENT', date: dp.date, driver_id: driverId, hsf_wheelbarrow: !!e.hsf_wheelbarrow, hsf_strap: !!e.hsf_strap, note: input.value } })
      .then(adoptDayPacket).catch(function (err) { toast((err && err.message) || 'Could not save that.'); });
  }
  function saveDpWeather() {
    var dp = state.dayPacket; if (!dp) return;
    var v = el('dp_weather') ? el('dp_weather').value : '';
    saveDpEdits();
    api('/operator/day-packet', { method: 'POST', body: { action: 'WEATHER', date: dp.date, line: v } })
      .then(function (d) { toast(d.weather_line ? 'Weather line saved.' : 'Weather line removed.'); adoptDayPacket(d); })
      .catch(function (err) { toast((err && err.message) || 'Could not save that.'); });
  }
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-act-change') === 'dp-equip-note') saveDpEquipmentNote(t.getAttribute('data-driver'), t);
  });

  /* DELIVER WITHOUT <DRIVER> THIS TIME (owner, 10/8): the one explicit way past a referral, for one order on
     one day, with a reason that is recorded. */
  function openReferralOverrideSheet(orderId) {
    var env = state.planEnvelope || {};
    var notes = (env.plan && env.plan.route_pins && env.plan.route_pins.referral_notes) || [];
    var n = notes.filter(function (x) { return x.order_id === orderId; })[0] || {};
    var first = wsFirst(n.driver_name || (referrals[orderId] && referrals[orderId].driver_name) || 'the referrer');
    var date = state.routeDate;
    openSheet({
      title: 'Deliver without ' + first + ' this time?',
      subtitle: (n.customer_name || 'This customer') + ' was referred by ' + first + '. They go with ' + first +
        ' unless you say otherwise. Say why; it is recorded.',
      okLabel: 'DELIVER WITHOUT ' + String(first).toUpperCase(),
      body: fieldHtml('ref_why', 'Why', 'Deliver without ' + first + ' this time'),
      onSave: function () {
        var why = val('ref_why');
        if (why.length < 3) return Promise.reject(new Error('Say why.'));
        return api('/operator/referral-override', { method: 'POST',
          body: { date: date, order_id: orderId, action: 'SET', reason: why } })
          .then(function () { toast('Delivering without ' + first + ' this time'); return loadPlan(); });
      }
    });
  }

  function openSheet(opts) {
    closeSheet();

    var back = document.createElement('div');
    back.className = 'sheet-backdrop';
    back.id = 'opSheet';
    back.innerHTML =
      '<div class="sheet" role="dialog" aria-modal="true">' +
        '<h2>' + esc(opts.title) + '</h2>' +
        (opts.subtitle ? '<p class="sub">' + esc(opts.subtitle) + '</p>' : '') +
        /* IDENTIFIED, so a sheet can be repainted after an async read.

           The ranked driver list is fetched when the sheet opens; without a
           handle on the body the sheet could only ever show what was known
           before the request, which is the whole thing this pass moved to the
           server. */
        '<div id="sheetBody">' + (opts.body || '') + '</div>' +
        /* staticActions (5.0H.82): a sheet with nothing to save keeps its Done at
           the end of the content, so a long list never folds a control under a
           sticky bar. Sheets with a Save keep the sticky bar. */
        '<div class="sheet-actions' + (opts.staticActions ? ' sheet-actions--static' : '') + '">' +
          (opts.okLabel === null ? ''
            : '<button type="button" class="btn ' + (opts.danger ? 'btn--danger' : 'btn--primary') + '" data-sheet-ok>' +
              esc(opts.okLabel || 'SAVE') + '</button>') +
          '<button type="button" class="btn btn--quiet" data-sheet-cancel>' +
            esc(opts.cancelLabel || 'Cancel') + '</button>' +
        '</div>' +
        '<p class="err" data-sheet-err hidden></p>' +
      '</div>';

    var close = function () { back.remove(); };
    back.addEventListener('click', function (e) { if (e.target === back) close(); });
    back.querySelector('[data-sheet-cancel]').addEventListener('click', close);

    /* Fitted now and again once fonts and async content have landed. */
    var settle = function () {
      fitSheet(back);
      setTimeout(function () { fitSheet(back); }, 250);
    };
    back.addEventListener('focusin', function () {
      setTimeout(function () { fitSheet(back); keepFocusedClear(back); }, 350);
    });

    var okBtn = back.querySelector('[data-sheet-ok]');
    if (!okBtn) {
      /* A pick-one sheet has no SAVE: choosing IS the action. */
      document.body.appendChild(back);
      settle();
      return back;
    }
    okBtn.addEventListener('click', function () {
      if (okBtn.disabled) return;
      /* Disabled while the request is in flight: a double tap must never send
         two saves, and the operator must never wonder whether it worked. */
      okBtn.disabled = true;
      var label = okBtn.textContent;
      okBtn.textContent = 'Working…';
      Promise.resolve(opts.onSave(back)).then(function (keepOpen) {
        if (keepOpen === 'keep') { okBtn.disabled = false; okBtn.textContent = label; return; }
        close();
      }, function (err) {
        okBtn.disabled = false;
        okBtn.textContent = label;
        var box = back.querySelector('[data-sheet-err]');
        /* SAY IT ONCE (5.0H.55, Part 2). A caller that has already put the
           explanation on the screen — beside the field it is about — marks the
           rejection `handled`, and the sheet adds nothing. Printing the same
           list a second time under the button is how a small phone screen ends
           up saying one thing twice and neither of them well. */
        if (err && err.handled) { box.hidden = true; box.textContent = ''; return; }
        box.textContent = (err && err.message) || 'That did not save. Your details are still here.';
        box.hidden = false;
      });
    });

    document.body.appendChild(back);
    settle();

    /* THE LIVE WINDOW SENTENCE (5.0H.58, Phase 2). Every sheet that carries a
       pair of delivery-time boxes gets the same behaviour without each one
       having to remember to ask for it: the preview under the boxes repaints
       on every keystroke, so a mis-set AM/PM is visible while the person is
       still looking at the field. */
    /* The wood question explains itself as you change the answer, because the
       three are not obviously different until you read what each one means. */
    var woodSel = back.querySelector('#tw_answer');
    if (woodSel) {
      woodSel.addEventListener('change', function () {
        var box = back.querySelector('#tw_means');
        var picked = (state.woodAnswers || []).filter(function (a) {
          return a.value === woodSel.value; })[0];
        if (box) box.textContent = picked ? picked.means : '';
      });
    }

    [['n_from', 'n_to'], ['o_from', 'o_to']].forEach(function (pair) {
      var a = back.querySelector('#' + pair[0]), b = back.querySelector('#' + pair[1]);
      if (!a && !b) return;
      var repaint = function () { paintWindowPreview(pair[0], pair[1]); };
      [a, b].forEach(function (node) {
        if (!node) return;
        node.addEventListener('input', repaint);
        node.addEventListener('change', repaint);
      });
      repaint();
    });

    if (opts.focus) {
      var f = back.querySelector(opts.focus);
      if (f) setTimeout(function () { f.focus(); }, 60);
    }
    return back;
  }

  /* Small helpers so the sheets below stay readable. */
  /* WHICH FIELDS HSF ACTUALLY NEEDS (5.0H.54, Parts 22-27).
   *
   * `req: true`   — HSF genuinely cannot plan or deliver without it.
   * `help: true`  — makes the delivery better; an order is fine without it.
   *
   * The test for a star is not "the database has this column" and not "it would
   * be nice to know". It is: could a driver do this delivery correctly if this
   * were blank? If yes, it is not required, however much somebody wants it.
   *
   * NEVER COLOUR ALONE. The yellow star is genuinely yellow, and the same
   * information is in the word beside it and in the field's own aria-label, so
   * the form works for somebody who cannot tell the two stars apart. */
  function fieldMark(opts) {
    if (opts.req) return '<span class="fmark fmark--req" aria-hidden="true">\u2605</span>' +
      '<span class="fmark-t">Required</span>';
    if (opts.help) return '<span class="fmark fmark--help" aria-hidden="true">\u2605</span>' +
      '<span class="fmark-t">Helpful</span>';
    return '';
  }

  /* ============================================================
     THE TIME A CUSTOMER MUST BE DELIVERED BETWEEN
     ============================================================

     WHAT THIS REPLACES, AND WHY IT WAS WORSE THAN NOTHING.

     The order form and the order editor both asked for a "time preference" and
     offered MORNING, AFTERNOON or EVENING. Two things were wrong with that, and
     the second one is serious:

       Nobody says "morning". They say "between five and ten", or "after I get
       home at four". A three-way dropdown cannot hold what the customer
       actually said, so it was either left blank or filled in with something
       approximately true.

       AND IT NEVER REACHED THE LOGISTICS SYSTEM AT ALL. `commitmentInterval`
       — the one function that turns a customer's promise into a constraint the
       planner has to satisfy — returns NOTHING for "MORNING". It is not a hard
       window, so it was never a hard window. Somebody could set a preference,
       see it on the card, and the route would be built as though the customer
       had said nothing.

     So the control is now two real times, and what it writes is the field the
     planner reads. `time_commitment` is consumed by the optimizer, by the
     approval preflight, and by the mid-day repair — write a real interval there
     and the whole chain honours it with no further change.

     THE FORMAT IS CHOSEN TO BE UNDERSTOOD, not to be clever: `5:00am-10:00am`
     is what `parseCommitment` already reads as a WINDOW, and what a person
     reads as a sentence. One-sided answers use `after` and `before`, which it
     also reads. (`not after 10:00am` parses as AFTER ten — the opposite of what
     it says — so it is never written.) */

  function hhmmToWords(v) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(v || '').trim());
    if (!m) return '';
    var h = Number(m[1]), mm = m[2];
    if (!isFinite(h) || h < 0 || h > 23) return '';
    var ampm = h >= 12 ? 'pm' : 'am';
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + mm + ampm;
  }

  /* Two boxes into the one sentence the planner reads. */
  function timeWindowText(from, to) {
    var a = hhmmToWords(from), b = hhmmToWords(to);
    if (a && b) return a + '-' + b;
    if (a) return 'after ' + a;
    if (b) return 'before ' + b;
    return null;
  }

  /* And back again, so editing an order shows the window it already has.
     Only the shapes this app writes are read back into the boxes — anything
     else a human typed is left alone and shown as their own words, because
     silently emptying "anytime except 11-1" into two blank boxes and then
     saving would destroy a real promise. */
  function timeWindowFields(text) {
    var t = String(text || '').trim();
    if (!t) return { from: '', to: '', other: '' };
    var to24 = function (h, m, ap) {
      h = Number(h); m = m ? Number(m) : 0;
      if (ap) { ap = ap.toLowerCase(); if (ap === 'pm' && h !== 12) h += 12; if (ap === 'am' && h === 12) h = 0; }
      if (!isFinite(h) || h > 23 || m > 59) return '';
      return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
    };
    var T = '(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?';
    var range = new RegExp('^' + T + '\\s*(?:-|–|to|and)\\s*' + T + '$', 'i').exec(t);
    if (range) {
      var f = to24(range[1], range[2], range[3] || range[6]);
      var l = to24(range[4], range[5], range[6]);
      if (f && l) return { from: f, to: l, other: '' };
    }
    var after = new RegExp('^(?:after|from|not before)\\s+' + T + '$', 'i').exec(t);
    if (after) { var af = to24(after[1], after[2], after[3]); if (af) return { from: af, to: '', other: '' }; }
    var before = new RegExp('^(?:before|by|not after)\\s+' + T + '$', 'i').exec(t);
    if (before) { var bf = to24(before[1], before[2], before[3]); if (bf) return { from: '', to: bf, other: '' }; }
    return { from: '', to: '', other: t };
  }

  /* The two boxes, as one row, with the customer's own words kept beside them
     when they said something this form cannot hold. */
  function timeWindowHtml(idFrom, idTo, text, opts) {
    var f = timeWindowFields(text);
    /* A DELIVERY WINDOW IS HELPFUL, NOT REQUIRED, and the form's own key
       explains what that star means. The two boxes are one question, so the
       mark goes on the question rather than on each box — a field marked twice
       reads as two optional things instead of one. */
    var mark = (opts && opts.help) ? fieldMark({ help: true }) : '';
    return '<div class="twin">' +
        '<span class="twin-q">Deliver between' + mark + '</span>' +
        '<div class="row twin-row">' +
          '<label class="field"><span>Not before</span>' +
            '<input type="time" id="' + idFrom + '" value="' + esc(f.from) + '"></label>' +
          '<label class="field"><span>Not after</span>' +
            '<input type="time" id="' + idTo + '" value="' + esc(f.to) + '"></label>' +
        '</div>' +
        '<p class="twin-preview" id="' + idFrom + '_preview"></p>' +
        (f.other
          ? '<p class="sub twin-other"><strong>This customer said:</strong> ' + esc(f.other) +
            '<br>Leave the boxes blank to keep those words, or set times to replace them.</p>'
          : '<p class="sub">Leave both blank if the customer is flexible. ' +
            'A time here is a promise the route has to keep.</p>') +
      '</div>';
  }

  /* What to save. `keepIfBlank` is the customer's existing words: two empty
     boxes mean "unchanged", never "delete what they told us". */
  /* THE SAME RULE, ON THE SCREEN, BEFORE THE SAVE (5.0H.58, Phase 2).

     The server is the authority — functions/_lib/delivery-window.mjs — and it
     refuses a contradictory window at every door. This is the same structural
     rule said instantly, beside the box, so a person is not told what they
     typed was wrong only after a round trip. Anything only the server can
     judge (how long this delivery takes) still comes back from the server and
     is placed against the same box by markServerField().

     WHAT IT MUST NEVER DO: swap the two times, or move the later one into
     tomorrow. Both are ways of pretending to understand a contradiction. */
  function windowMinutesOf(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    var h = Number(m[1]), mm = Number(m[2]);
    if (!isFinite(h) || h < 0 || h > 23 || mm < 0 || mm > 59) return null;
    return h * 60 + mm;
  }
  function windowWords(mins) {
    if (mins === null) return '';
    var h = Math.floor(mins / 60), m = mins % 60;
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + String(m).padStart(2, '0') + ' ' + ap;
  }
  function windowShort(mins) { return windowWords(mins).replace(':00 ', ' '); }

  var DAY_OPEN = 6 * 60, DAY_SHUT = 20 * 60;

  function windowVerdict(from, to) {
    var a = windowMinutesOf(from), b = windowMinutesOf(to);
    if (a !== null && b !== null) {
      if (a === b) {
        return { ok: false, field: 'to',
          says: 'Latest time must be after earliest time. Both are ' + windowShort(a) +
                ' — a delivery needs time between them.' };
      }
      if (b < a) {
        return { ok: false, field: 'to',
          says: 'Latest time must be after earliest time. For ' + windowShort(b) + '\u2013' +
                windowShort(a) + ', enter ' + windowShort(b) + ' first.' };
      }
      return { ok: true, preview: 'Deliver between ' + windowWords(a) + ' and ' + windowWords(b) };
    }
    if (a !== null) {
      if (a >= DAY_SHUT) {
        return { ok: false, field: 'from',
          says: 'After ' + windowShort(a) + ' leaves no delivery time that day. HSF delivers ' +
                'between ' + windowShort(DAY_OPEN) + ' and ' + windowShort(DAY_SHUT) + '.' };
      }
      return { ok: true, preview: 'Deliver after ' + windowWords(a) };
    }
    if (b !== null) {
      if (b <= DAY_OPEN) {
        return { ok: false, field: 'to',
          says: 'Before ' + windowShort(b) + ' leaves no delivery time that day. HSF delivers ' +
                'between ' + windowShort(DAY_OPEN) + ' and ' + windowShort(DAY_SHUT) + '.' };
      }
      return { ok: true, preview: 'Deliver before ' + windowWords(b) };
    }
    return { ok: true, preview: '' };
  }

  /* THE SENTENCE UNDER THE TWO BOXES. It says back what was entered, in the
     words a person would use, so a mis-set AM/PM is visible before saving. */
  function paintWindowPreview(idFrom, idTo) {
    var out = document.getElementById(idFrom + '_preview');
    if (!out) return;
    var v = windowVerdict(val(idFrom), val(idTo));
    if (!v.ok) {
      out.className = 'twin-preview twin-preview--bad';
      out.textContent = v.says;
      return;
    }
    out.className = 'twin-preview';
    out.textContent = v.preview || 'Any time that day.';
  }

  /* A SERVER REFUSAL THAT NAMES A BOX GOES BESIDE THAT BOX. `from`/`to` are
     what the API calls the two ends; the sheet knows its own element ids. */
  function markServerField(err, idFrom, idTo) {
    var e = err && err.payload && err.payload.error;
    if (!e || !e.field) return false;
    var id = e.field === 'from' ? idFrom : (e.field === 'to' ? idTo : null);
    if (!id || !document.getElementById(id)) return false;
    markMissing([{ field: id, says: e.message || 'Check this time.' }]);
    paintWindowPreview(idFrom, idTo);
    return true;
  }

  function timeWindowValue(idFrom, idTo, keepIfBlank) {
    var text = timeWindowText(val(idFrom), val(idTo));
    if (text) return text;
    var f = timeWindowFields(keepIfBlank);
    return f.other ? keepIfBlank : null;
  }

  function fieldHtml(id, label, value, opts) {
    opts = opts || {};
    var attrs = 'id="' + id + '"' +
      (opts.type ? ' type="' + opts.type + '"' : '') +
      (opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '') +
      (opts.inputmode ? ' inputmode="' + opts.inputmode + '"' : '');
    var input = opts.textarea
      ? '<textarea id="' + id + '" rows="' + (opts.rows || 3) + '">' + esc(value || '') + '</textarea>'
      : '<input ' + attrs + ' value="' + esc(value === null || value === undefined ? '' : value) + '">';
    return '<label class="field' + (opts.req ? ' field--req' : '') + '">' +
      '<span>' + esc(label) + fieldMark(opts) + '</span>' + input + '</label>';
  }
  /* NAME TRUTH: THE MINIMAL TITLE PICKER (owner rule 2026-10-06, customer-messaging-1).
     Mr. / Ms. / Not known, beside the name and nothing more. "Not known" greets the customer by an obvious
     first name's Mr./Ms. + surname (owner 2026-10-12) or, for any other name, by first name, and a surname with no title and no first name is CUSTOMER
     NAME REQUIRED. The line under it is the greeting every customer draft uses, as last saved. */
  function pickerTitle(t) {
    var b = String(t || '').toLowerCase().replace(/[.\s]/g, '');
    return b === 'mr' ? 'Mr.' : ((b === 'ms' || b === 'mrs' || b === 'miss') ? 'Ms.' : '');
  }
  function titlePickerHtml(id, value, truth) {
    var greet = truth
      ? (truth.greeting
        ? '<p class="sub name-greet" data-greet="' + esc(truth.greeting_kind || '') + '">Texts greet them as: <strong>' +
            esc(truth.greeting) + '</strong></p>'
        : '<p class="sub name-greet note-inline--warn" data-greet="REQUIRED"><strong>CUSTOMER NAME REQUIRED</strong>' +
            (truth.why ? ' ' + esc(truth.why) : '') + '</p>')
      : '';
    return selectHtml(id, 'Mr. or Ms.', pickerTitle(value), [
      { value: '', label: 'Not known' }, { value: 'Mr.', label: 'Mr.' }, { value: 'Ms.', label: 'Ms.' }
    ]) + greet;
  }
  function selectHtml(id, label, value, options, opts) {
    opts = opts || {};
    return '<label class="field' + (opts.req ? ' field--req' : '') + '">' +
      '<span>' + esc(label) + fieldMark(opts) + '</span><select id="' + id + '">' +
      options.map(function (o) {
        var v = typeof o === 'string' ? o : o.value;
        var t = typeof o === 'string' ? (o || '—') : o.label;
        return '<option value="' + esc(v) + '"' +
          (String(value || '') === String(v) ? ' selected' : '') + '>' + esc(t) + '</option>';
      }).join('') + '</select></label>';
  }
  var val = function (id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; };

  function markTextsChecked() {
    return api('/operator/messages-due', { method: 'POST', body: { action: 'TEXTS_CHECKED' } })
      .then(function () { toast('Marked as checked for today'); renderToday(); })
      .catch(function (err) { toast('Failed: ' + err.message); });
  }

  function openAlreadyHandledSheet(orderId, type) {
    openSheet({
      title: 'Already handled?',
      subtitle: 'Use this when a call or a conversation already did the job',
      okLabel: 'MARK HANDLED',
      focus: '#h_note',
      body: fieldHtml('h_note', 'What happened?', '', { textarea: true, rows: 3 }) +
        '<p class="sub">This is recorded as a conversation, not as a text that was sent.</p>',
      onSave: function () {
        return api('/operator/messages-due', {
          method: 'POST',
          body: { order_id: orderId, type: type, action: 'ALREADY_HANDLED', note: val('h_note') || null }
        }).then(function () { toast('Marked handled'); renderToday(); });
      }
    });
  }

  function openInfo(title, html) {
    var box = document.createElement('div');
    box.className = 'card';
    box.className += ' float-panel';
    box.innerHTML = '<h2>' + esc(title) + '</h2>' + html +
      '<button type="button" class="btn btn--primary" style="width:100%">CLOSE</button>';
    box.querySelector('button').addEventListener('click', function () { box.remove(); });
    document.body.appendChild(box);
  }

  /* ---------- boot ---------- */

  var device = loadDevice();
  if (device && device.token) bootDevice(device); else showEnroll();
})();
