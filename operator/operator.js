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

  var OPERATOR_BUILD = 'Operator 5.0H.81B';

  var state = {
    screen: 'today',
    token: '',
    orders: [],
    drivers: [],
    routes: [],
    routeDetail: null,
    selectedOrderId: '',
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
    return fetch('/api' + path, {
      method: options.method || 'GET',
      headers: headers,
      cache: 'no-store',
      body: options.body ? JSON.stringify(options.body) : undefined
    }).then(function (res) {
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

  var DEVICE_KEY = 'hsfOperatorDevice_v1';   // { token, identity, pinHash, label }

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
    /* Nothing protected is left on screen behind the auth card. */
    if (locked) { var m = el('main'); if (m) m.innerHTML = ''; }
  }

  function showPin() {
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
    el('enrollCard').hidden = false;

    var waiting = opRequest();
    if (waiting) { showEnrollWaiting(waiting); return; }

    fetch('/api/operator/device-request?state=1', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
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
          el('bootstrapWhy').innerHTML = '<strong>First phone.</strong> ' +
            'No Operator phone is connected yet, so this one is approved with the ' +
            'owner secret. Every phone after it is approved from a phone that is ' +
            'already connected.';
        }
      })
      .catch(function () {
        /* Offline or the endpoint is unreachable: fall back to the path that
           does not depend on another phone being reachable. */
        el('approveOnceBox').hidden = true;
        el('bootstrapBox').hidden = false;
        el('bootstrapToggle').hidden = true;
        el('bootstrapWhy').innerHTML = '<strong>Could not reach the server.</strong> ' +
          'Try again with a connection. Approving a phone needs the server.';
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
    var ui = loadUi();
    if (ui.screen) state.screen = ui.screen;
    /* A REMEMBERED DAY IS STILL A DAY THAT MUST BE REAL. A corrupted or
       part-written localStorage value used to become the selected date
       unchecked, and every heading on the screen then named `Invalid Date`. */
    if (ui.routeDate) adoptRouteDate(ui.routeDate);
    requestPersistentStorage();
    render();
  }

  function unlockWith(device) {
    state.token = device.token;
    state.identity = device.identity;
    return api('/operator/enroll').then(function () {
      showApp();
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
            toast('This device is registered as ' + res.d.identity + '. From now on it just asks for your PIN.');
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
  el('moreBtn').addEventListener('click', function () {
    state.screen = (state.screen === 'more' || String(state.screen).indexOf('more:') === 0)
      ? 'today' : 'more';
    render();
  });

  /* ---------- screens ---------- */

  function render() {
    /* The day view is reached FROM Today, so while it is open Today stays lit.
       A tab bar with nothing lit reads as "you are lost". */
    var lit = (state.screen === 'routes' || state.screen === 'saturday') ? 'today' : state.screen;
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

  window.addEventListener('online', function () { state.online = true; if (state.token) render(); });
  window.addEventListener('offline', function () { state.online = false; if (state.token) render(); });

  document.getElementById('tabs').addEventListener('click', function (e) {
    /* A tab tap while locked does nothing at all — not even a screen change
       that would call render() and wipe the auth card out of the DOM. */
    if (state.locked) return;
    var t = e.target.closest('[data-screen]');
    if (!t) return;
    state.screen = t.getAttribute('data-screen');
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
          statusPill(o.order_status) +
          (o.needs_review ? '<span class="pill pill--warn">DUPLICATE REVIEW</span>' : '') +
          (o.source_count > 1 ? '<span class="pill">' + o.source_count + ' SOURCES</span>' : '') +
          (!o.address ? '<span class="pill pill--bad">NO ADDRESS</span>' : '') +
        '</div>' +
        '<p class="sub">' + esc([o.package || 'PACKAGE?', o.service || 'SERVICE?'].join(' · ')) +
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
    return '<div style="margin-top:8px">' +
      (o.phone_ok === false
        ? '<span class="pill pill--bad">PHONE NEEDED</span> ' +
          '<span class="sub">No number, so there is nothing to send. Add one, or use ' +
          'ALREADY HANDLED on TODAY.</span>'
        : btnHtml('ACKNOWLEDGE \u2014 SUGGESTED DRAFT', 'ack', o.id, 'btn--primary btn--sm')) +
      '<span class="sub" style="margin-left:8px">Confirms you received the order. It does not schedule anything.</span>' +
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
    { sel: '.card--decide',   owner: 'board' },
    { sel: '#saturdayCard',   owner: 'board' },
    { sel: '#assignCard',     owner: 'board' },
    { sel: '#byDriverCard',   owner: 'board' },
    { sel: '#planCard',       owner: 'plan' },
    { sel: '#eligCard',       owner: 'plan' },
    { sel: '#moneyCard',      owner: 'economics' },
    { sel: '#mapCard',        owner: 'map' },
    { sel: '#dbCard',         owner: 'comms' }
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
    }
    refreshDay(why || 'date changed');
    return true;
  }

  /* Every heading on the day screen that names the day. One function, so a new
     heading is added in one place and cannot be the one that gets forgotten. */
  function paintDayHeadings() {
    var words = satDateWords(state.routeDate);
    var set = function (id, text) { var n = el(id); if (n) n.textContent = text; };
    set('decideH', 'Who can drive ' + words + '?');
    set('assignH', 'Orders on ' + words);
    set('moneyDayH', 'Money for ' + words);
    set('byDriverH', words + ', driver by driver');
    set('eligH', 'Every order for ' + words);
    set('mapDayH', words + ' on a map');
    set('dbH', 'Day-before texts for ' + words);
  }

  /* THE WHOLE DAY, RELOADED TOGETHER. Nothing may reload a subset: a screen
     where the plan is Saturday's and the money is last week's is exactly the
     defect this section exists to remove. */
  function refreshDay(why) {
    state.dayRefreshReason = why || '';
    loadPlan(); loadBoard(); loadDayBefore(); loadDayEconomics(); loadMap();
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
    '</section>';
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

    send(false).then(function (r) {
      var d = r && r.data;
      if (d && d.needs_confirmation) {
        /* The consequence, in the customer's terms, before it happens. */
        var who = (d.breaks_promise || []).map(function (b) { return b.name; }).join(' and ');
        if (!confirm(d.message + '\n\n' + who)) return;
        return send(true).then(function (r2) { afterDefer(r2); });
      }
      afterDefer(r);
    }).catch(function (err) {
      toast('Nothing was moved — ' + (err && err.message ? err.message : 'try again'));
    });
  }

  function afterDefer(r) {
    var d = r && r.data;
    if (!d || d.ok !== true) {
      toast('Nothing was moved.');
      return;
    }
    var who = (d.moved || []).map(function (m) { return m.customer_name; }).join(', ');
    toast(who + ' moved off this Saturday. ' + (d.next_step || ''));
    /* Re-plan the day WITHOUT them and show the result, because the question
       "does it fit now?" is the only one Harlan has left. */
    renderRoutes();
  }

  /* SATURDAY WILL NOT FIT, AND HERE IS THE ONE DECISION.
   *
   * Appears ONLY when no plan exists that serves everybody — never because a
   * day is merely expensive or long. On an ordinary Saturday this returns an
   * empty string and the screen is exactly what it was before, which is the
   * most important property it has: a capacity decision that shows up on a day
   * that fits is a new chore, and removing chores is the point of the product.
   *
   * The reasoning has already been done by the time this renders. Harlan is not
   * asked to compare promises against revenue against driver hours — he is told
   * how many deliveries can be made without breaking a promise, which customer
   * the software would move, and why in one sentence. When two answers are
   * genuinely close he is told that too, because pretending to certainty about
   * which customer to disappoint is worse than admitting the numbers are level
   * and letting the person who knows them decide.
   *
   * Nothing here says penalty, score, objective or solver. If a sentence would
   * not survive being read aloud to the customer it is about, it does not
   * belong on this screen. */
  function overCapacityHtml(rec, env, pl) {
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
        '<button type="button" class="btn btn--primary btn--sm" data-act="defer-move" ' +
          'data-ids="' + esc((rec.deferred || []).map(function (d) { return d.order_id; }).join(',')) + '">' +
          'MOVE TO NEXT DELIVERY DAY</button>' +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="defer-review">REVIEW</button>' +
      '</div>' +
      '<p class="sub sub--quiet">Nothing is cancelled and nobody is told anything ' +
        'until you say so.</p>' +
    '</section>';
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
  function exceptionCard(who, what, why, actionsHtml) {
    return '<div class="exc">' +
      '<p class="exc-who">' + who + '</p>' +
      (what ? '<p class="exc-what">' + what + '</p>' : '') +
      (why ? '<p class="exc-why">' + why + '</p>' : '') +
      (actionsHtml || '') +
    '</div>';
  }

  function renderToday() {
    var today = HSFBusinessDate.today();
    el('main').innerHTML =
      (state.online ? '' :
        '<section class="card"><p class="note-inline"><strong>OFFLINE — WHAT YOU ARE ' +
        'LOOKING AT MAY BE OUT OF DATE.</strong> This is the last thing that loaded. ' +
        'Changes are blocked until you are back on.</p></section>') +
      /* THE DAY LEADS, NOT THE BACKLOG (5.0H.58, Phase 4).
       *
       * These two were the other way round, so TODAY opened with "46 THINGS
       * NEED YOU" and a wall of identical red buttons, and the state of the
       * Saturday — the reason the screen exists — was somewhere below them.
       * Harlan's first question is what day he is in. */
      '<div id="stageBody"></div>' +
      '<div id="needsBody"><section class="card"><p class="empty">Loading…</p></section></div>';

    api('/operator/today?date=' + today).then(function (d) {
      state.todayData = d;
      var real = (d.needs_you || []).filter(function (n) { return n.severity !== 'INFO'; });

      /* ONE MONEY EXCEPTION, NOT ONE PER PAYMENT.

         Money obligations arrive one per customer. Six unpaid deliveries is one
         job — open MONEY and work through it — not six cards that push the
         truck problem off the screen. */
      var moneyKinds = { MONEY: 1, PAYMENT: 1, UNPAID: 1, RECONCILE: 1 };
      var moneyOnes = real.filter(function (n) {
        return moneyKinds[String(n.type || '').split('_')[0]] ||
               /money|paid|payment|owes|owed/i.test(String(n.title || ''));
      });
      var others = real.filter(function (n) { return moneyOnes.indexOf(n) < 0; });

      /* A LIST, not a string, so the first one can lead and the rest can be
         put behind a tap. Money goes last on purpose: it is real work, and it
         is never the thing that stops a Saturday leaving the barn. */
      var cardList = others.map(todayExceptionHtml);

      if (moneyOnes.length) {
        cardList.push(exceptionCard(
          esc(moneyOnes.length === 1 ? moneyOnes[0].title
              : moneyOnes.length + ' deliveries have not been paid for'),
          moneyOnes.length === 1 ? esc(moneyOnes[0].detail || '')
            : 'They are all on the money screen, worst first.',
          'Money that is owed does not chase itself.',
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-act="go-money">OPEN THE MONEY SCREEN</button>' +
          '</div>'));
      }

      var n = others.length + (moneyOnes.length ? 1 : 0);
      var sat = d.saturday;

      /* ONE DOMINANT OBLIGATION (5.0H.58, Phase 4).
       *
       * Every card carried its own red primary button, so a morning with forty
       * outstanding acknowledgements was forty red buttons of equal weight and
       * no way to tell which one mattered. The first one leads; the rest are
       * behind a tap, still one tap away, and still counted honestly. */
      var first = cardList.length ? cardList[0] : '';
      var rest = cardList.slice(1);
      el('needsBody').innerHTML = n
        ? '<section class="card">' +
            '<h2>' + (n === 1 ? 'One thing needs you' : n + ' things need you') + '</h2>' +
            first +
            (rest.length
              ? '<details class="morework"><summary>' + rest.length +
                  ' more' + (n > rest.length + 1 ? '' : '') + '</summary>' +
                  rest.join('') + '</details>'
              : '') +
            (d.needs_more_approvals
              ? '<p class="note-inline"><strong>' + d.needs_more_approvals +
                ' more waiting on you.</strong> Clear these, and the next ones appear.</p>' : '') +
            (d.needs_more ? '<p class="sub">and ' + d.needs_more +
              ' more — work through these first.</p>' : '') +
          '</section>'
        : '<section class="card card--clear"><h2>You’re caught up.</h2>' +
            '<p class="sub">Nothing needs you right now.' +
            (sat ? ' ' + esc(satDateWords(sat.date).replace(/^(\w)(.*)$/, function (m, a, b) {
              return a + b.toLowerCase(); })) + ' is ' +
              esc(String(sat.stage_label || '').toLowerCase()) + '.' : '') +
            '</p>' +
            '<p class="sub">Deliveries that go normally stay quiet on purpose.</p>' +
          '</section>';

      /* THE DAY PAINTS FIRST (5.0H.78). The one-next-action card needs a
         solved route, so it arrives a moment later and slots in above. A
         screen that appears immediately and fills in one card beats a screen
         that waits for the optimizer. */
      el('stageBody').innerHTML = '<div id="preflightBody"></div>' +
        saturdayStageHtml(sat) + driverRowsHtml(sat);
      if (sat && sat.preflight_available && sat.date) {
        api('/operator/saturday-preflight?date=' + encodeURIComponent(sat.date))
          .then(function (r) {
            var pf = r && r.preflight;
            if (!pf) return;
            state.preflight = pf;
            var box = el('preflightBody');
            if (box) box.innerHTML = preflightHtml(pf);
            /* NOTHING ELSE ON THE SCREEN IS TOUCHED. The day card was already
               drawn with the right emphasis, decided from `preflight_available`
               before this request was even sent — see saturdayStageHtml(). A
               callback that restyles a card the person is already looking at is
               a race with their eye as well as with the test harness. */
          }).catch(function () { /* the screen is still correct without it */ });
      }

      /* THE BADGE IS THE SERVER'S NUMBER (5.0H.48B, Part 11).

         This counted the cards that happened to be on the screen, which are
         capped — so the tab said 27 while the endpoint said 58 about the same
         morning, and nothing anywhere defined what the number was allowed to
         include. What needs a person now is a judgement, and judgements belong
         in one place. `n` above still decides the LAYOUT of the cards. */
      var badge = el('todayBadge');
      /* NO FALLBACK (5.0H.58, Phase 4). This used to fall back to `n`, the
         number of cards on screen, whenever the server did not send a count —
         which is how a badge ends up showing a backlog of historical records
         instead of work. A badge with nothing authoritative behind it shows
         nothing. */
      var count = (d.action_count === undefined || d.action_count === null) ? 0 : d.action_count;
      if (badge) { if (count) { badge.textContent = count; badge.hidden = false; } else { badge.hidden = true; } }
    }).catch(function (err) {
      el('needsBody').innerHTML = '<section class="card"><p class="err">' + esc(err.message) + '</p></section>';
    });
  }

  /* One exception, rendered in the one shape. The action set is chosen by what
     the obligation actually supports — a card with a button that cannot finish
     the job is worse than a card with no button. */
  function todayExceptionHtml(nx) {
    var actions = '';
    /* A PHONE THAT PAIRED ITSELF (2026-09-05). The approval tap is gone; the
       control that replaced it is right here, on the card that announced the
       phone, so the owner never has to go looking for a Devices screen. */
    if (nx.device_id) {
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="revoke-driver-dev" ' +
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
    } else if (nx.obligation_type === 'THANK_REVIEWER' ||
               nx.obligation_type === 'REVIEW_SERVICE_FOLLOW_UP') {
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="thank-open" ' +
            'data-id="' + esc(nx.entity_id) + '">REVIEW &amp; SEND</button>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="thank-handled" ' +
            'data-id="' + esc(nx.entity_id) + '">ALREADY HANDLED</button>' +
        '</div>';
    } else if (nx.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED') {
      /* THE ONE CARD FOR AN ADDRESS THAT COSTS MORE TO REACH THAN IT PAYS
         (5.0H.58, Phase 6). It opens the screen that holds the working, the
         message and the three answers, because the decision needs all three
         and none of them fits on a card. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="distance-open" ' +
            'data-id="' + esc(nx.entity_id) + '">PRICE THIS DELIVERY</button>' +
        '</div>';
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
          '<button type="button" class="btn btn--quiet btn--sm" data-act="more-open" ' +
            'data-id="reviews">OPEN REVIEWS</button>' +
        '</div>';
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
    } else if (nx.type === 'CHECK_TEXTS') {
      actions = nx.checked_today ? '<p class="sub">Done for today.</p>'
        : '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--primary" data-act="texts-checked">I CHECKED</button>' +
          '</div>';
    } else if (nx.driver_id) {
      /* A truck nobody has measured is the single most common thing that stops
         a Saturday, and it is repairable from here. */
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="fix-truck" ' +
            'data-id="' + esc(nx.driver_id) + '">SAY WHAT IT CAN CARRY</button>' +
        '</div>';
    } else if (nx.order_id) {
      actions = '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--primary" data-act="order-edit" ' +
            'data-id="' + esc(nx.order_id) + '">OPEN THIS ORDER</button>' +
        '</div>';
    }
    return exceptionCard(esc(nx.title), esc(nx.detail || ''),
      esc(nx.recommended_action || ''), actions);
  }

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

  function orderIsActive(o) {
    var st = String(o.order_status || '').toUpperCase();
    if (st === 'COMPLETED' || st === 'CANCELED' || st === 'VOID') return false;
    return true;
  }

  function renderOrders() {
    var tab = state.orderTab || 'ACTIVE';
    el('main').innerHTML =
      '<section class="card">' +
        /* THE RAREST ACTION WAS THE LOUDEST THING ON THE SCREEN (5.0H.71).
           HSF's orders arrive by themselves — all 263 in production came
           through intake, and every order on the next real Saturday is a
           website order. Manual entry is for the phone call and the text
           message, and it was a full-width brand-red block above everything,
           on a screen whose actual job is finding and reading orders.
           It is one tap away and no longer the first thing the eye lands on. */
        '<div class="row">' +
          '<label class="field" style="flex:1 1 auto"><span>Search</span>' +
            '<input id="orderSearch" placeholder="Name, address or phone" value="' + esc(state.orderQuery || '') + '"></label>' +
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
        '<button type="button" class="btn btn--quiet btn--sm addbyhand" data-act="new-order">' +
          '+ Add an order by hand</button>' +
      '</section>' +
      '<section class="card"><h2 id="orderListTitle">Orders</h2>' +
        '<div id="orderList"><p class="empty">Loading…</p></div></section>';

    var search = el('orderSearch');
    search.addEventListener('input', function () {
      state.orderQuery = search.value;
      paintOrders();
    });

    loadOrders();
  }

  function loadOrders() {
    return api('/operator/orders').then(function (data) {
      state.orders = data.orders || [];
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
    if (title) title.textContent = tab === 'ACTIVE' ? 'Active orders'
      : (tab === 'COMPLETED' ? 'Completed' : 'All orders');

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
        '<span>' + (o.is_service_recovery_fulfilment
          ? (o.recovery_pricing_treatment === 'COMPLIMENTARY' ? 'No charge' : esc(money))
          : esc(money)) + '</span></div>' +
      (o.is_service_recovery_fulfilment
        ? '<p class="rowcard-meta"><strong>MAKE-GOOD</strong> · ' +
            esc(o.recovery_what || '') + '</p>'
        : '') +
      '<p class="rowcard-meta">' +
        /* WORDS A PERSON USES (5.0H.49C). "JUNIOR · STACKED · for 2181-06-09 ·
           NEW" was three enums and an ISO date on a customer's row. */
        [o.items_summary || humanPackage(o.package), o.service ? String(o.service).toLowerCase() : '',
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
        if (l.package === 'CUSTOM') {
          var p = Number(l.custom_pieces);
          if (l.custom_pieces === '' || !isFinite(p) || p <= 0) {
            errors[i] = 'A CUSTOM line needs a piece count.';
          }
        }
      });
      return Object.keys(errors).length === 0;
    };

    function lineHtml(l, i) {
      var isCustom = l.package === 'CUSTOM';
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
        (isCustom
          ? '<label class="field"><span>How many pieces?</span>' +
            '<input type="number" inputmode="numeric" min="1" step="1" ' +
              'data-line-field="custom_pieces" data-line="' + i + '" value="' + esc(l.custom_pieces) + '"></label>'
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
              sub.textContent = l.quantity + ' × ' + l.package +
                (l.each_display ? ' at $' + l.each_display + ' each' : '') +
                (l.line_display ? ' = $' + l.line_display : '');
            }
          });
          if (!box) return;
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
              esc(String(r.junior_equivalents)) + ' junior-equivalents of load · ' +
              esc(r.basis || '') + '</p>';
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

  function openOrderSheet(orderId) {
    api('/operator/orders/' + orderId).then(function (d) {
      var o = d.order;
      var finished = !orderIsActive(o);
      var driverOptions = [{ value: '', label: 'No preference' }].concat(
        (state.roster || []).filter(function (r) {
          var role = String(r.role || '').toUpperCase();
          return role === '' || role === 'DRIVER' || role === 'BOTH';
        }).map(function (r) { return { value: r.id, label: r.display_name }; }));

      var body =
        '<div class="pricebox" id="priceBox">' +
          '<strong id="priceNow">$' + esc(d.pricing.amount_due_display || '—') + '</strong>' +
          '<span id="priceBasis">' + esc(d.pricing.basis || '') + '</span>' +
        '</div>' +
        (finished ? '<p class="note-inline"><strong>This job is finished.</strong> ' +
          'Changing it is a correction: the original delivery record is kept and your reason is logged.</p>' : '') +
        fieldHtml('o_name', 'Customer name', o.customer_name) +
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
        selectHtml('o_pref_driver', 'Preferred driver (a preference, not an assignment)',
          o.preferred_driver_id, driverOptions) +
        fieldHtml('o_override', 'Amount override (leave blank to use the standard price)',
          o.amount_override_cents === null || o.amount_override_cents === undefined
            ? '' : (o.amount_override_cents / 100).toFixed(2), { inputmode: 'decimal' }) +
        fieldHtml('o_override_why', 'Why override?', o.amount_override_reason) +
        fieldHtml('o_notes', 'Notes', o.notes, { textarea: true }) +
        selectHtml('o_status', 'Status', o.order_status,
          ['NEW', 'ACKNOWLEDGED', 'SCHEDULED', 'ASSIGNED', 'COMPLETED', 'CANCELED']) +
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
              toast(res.corrected_record ? 'Correction saved and logged' : 'Saved');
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
          ? '<p class="note-inline"><strong>UNSAVED DRAFT</strong> — this was typed but never ' +
            'created. Finish it and tap CREATE ORDER, or clear the fields.</p>'
          : '') +
        ORDER_KEY_HTML +
        fieldHtml('n_name', 'Customer name', draft.n_name, { req: true }) +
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
          customer_name: val('n_name'), phone: val('n_phone'), address: val('n_address'),
          items: newEditor.items(), service: val('n_service'),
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
          toast(res.decision === 'DUPLICATE'
            ? 'Detected as a duplicate and attached to the existing order'
            : 'Order created');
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
    el('main').innerHTML =
      /* This screen is reached FROM Today now, so it needs a way back that is
         not the browser's. */
      '<button type="button" class="btn btn--quiet btn--sm backlink" data-act="go-today">' +
        '\u2190 Today</button>' +

      /* THE DECISION COMES FIRST (5.0H.55, Parts 6-8).
       *
       * A screenshot of this screen showed the whole first phone viewport spent
       * on a date field, a Refresh button, a proposal button with a three-line
       * explanation, two tool buttons and six metric cards — and not one word
       * about the thing Harlan actually opened it to do, which is say who can
       * drive. The decision was below the fold on every phone.
       *
       * So the driver decision is now the first content on the screen, and
       * everything that used to sit above it is a compact utility row beneath.
       * The metrics are not deleted — several of them genuinely matter once the
       * decision is made — they are simply no longer standing in front of it. */
      '<section class="card card--decide">' +
        /* THE HEADING IS REDRAWN WITH THE BOARD, NOT ONCE (5.0H.56, Part 1).
           `renderRoutes` runs once; changing the date reloads the board without
           re-rendering the screen. So the question kept naming the day it was
           first drawn for while the date field showed the one Harlan had chosen
           — "Who can drive Saturday, September 5?" above a field reading
           02/24/2029. Saying who can drive on the wrong Saturday is not a
           cosmetic defect. */
        '<h2 class="decide-h" id="decideH">Who can drive ' +
          esc(satDateWords(state.routeDate)) + '?</h2>' +
        '<div id="whoDrives"><p class="empty">Loading the roster…</p></div>' +
      '</section>' +

      '<section class="card">' +
        '<div class="row utilrow">' +
          '<label class="field" style="flex:0 0 170px"><span>Route date</span>' +
            '<input type="date" id="routeDate" value="' + esc(state.routeDate) + '"></label>' +
          '<button type="button" class="btn btn--quiet btn--sm" id="reload">Refresh</button>' +
        '</div>' +
        /* TWO BUTTONS, ONE VERB, TWO COMPLETELY DIFFERENT EFFECTS
           (5.0H.24, Parts 11 & 12).

           This screen offered SUGGEST PLAN FOR THIS DAY as its big primary
           button at the top, and SUGGEST ASSIGNMENTS as another big primary
           button further down. Both say "suggest". Only ONE of them changes
           anything: SUGGEST ASSIGNMENTS writes the draft that puts customers on
           drivers. This one only renders the engine's proposal into a card, and
           leaves the day exactly as it was.

           So the more prominent button was the one that did nothing to the day
           — and a person tapping it, seeing a plan appear, and moving on would
           reasonably believe Saturday had been assigned.

           It keeps its place because looking at the proposal before committing
           to it is a reasonable thing to want. It no longer claims the verb or
           the prominence of the control that actually does the work. */
        '<div class="rowcard-actions">' +
          '<button type="button" class="btn btn--dark btn--sm suggestbtn" ' +
            'data-act="suggest-plan">SEE THE RECOMMENDED PLAN</button>' +
        '</div>' +
        '<p class="sub">Shows what the app would do. It does not assign anybody \u2014 ' +
          'SUGGEST ASSIGNMENTS, further down, is the one that fills the day.</p>' +
        '<div class="rowcard-actions">' +
          ROUTE_TOOLS.map(function (t) {
            return '<button type="button" class="btn btn--dark btn--sm" data-act="more-open" ' +
              'data-id="' + esc(t.id) + '">' + esc(t.title.toUpperCase()) + '</button>';
          }).join('') +
        '</div>' +
      '</section>' +
      /* THE BOARD COMES FIRST, ABOVE THE PLAN (5.0H.11, Gate 5).

         The eligibility service has named every order's category for a date
         since 5.0H.8, and no screen consumed it — which is how a real $590
         order could be booked for Saturday and simply not appear anywhere. A
         plan that cannot be made is not an explanation; the list of what is
         waiting, and why, is. So it is rendered before the plan, always, and
         it does not depend on a plan existing. */
      /* WHAT THE DAY IS WORTH, AND WHAT IS ABOUT TO FALL THROUGH (5.0H.18, Part 3).

         Above the plan and above the order list, because it is the question the
         business runs on and every screen before this one answered only
         logistics. "Two unassigned orders" is a state; "$590 at risk, because
         nobody is assigned, fixed by two taps" is a decision. */
      /* THE SATURDAY, IN ONE CARD, WITH THE ONE BUTTON (5.0H.19, Parts 1 and 4).

         Above everything, because it answers the questions Harlan actually opens
         this screen with — how many orders, what are they worth, who is
         available, how many barn trips, what is still unassigned, what is
         blocking the day — and then offers the single tap that fills the draft. */
      '<section class="card" id="saturdayCard"><h2 id="saturdayTitle">This Saturday</h2>' +
        '<div id="saturdayBody"><p class="empty">Loading…</p></div></section>' +
      /* THE CUSTOMER CARDS, WHERE A PERSON CAN SEE THEM (5.0H.19, Part 2).

         `paintAssignmentBoard` has written to an element called
         `unassignedBody` since 5.0H.14 — and no screen in this app ever
         contained one. The two-tap assignment cards, the ASSIGN DRIVER buttons
         and the UNDO were all rendered into nothing. Together with the
         undefined `closeSheet()` that is two independent reasons the headline
         feature of two passes could not have worked in a browser, and the
         backend tests could not see either one because they called the endpoint.

         It sits directly under the Saturday card because Part 2 begins "once a
         customer card is visible", and it was never visible. */
      '<section class="card" id="assignCard"><h2 id="assignH">Orders on ' +
        esc(satDateWords(state.routeDate)) + '</h2>' +
        '<div id="unassignedBody"><p class="empty">Loading…</p></div></section>' +
      '<section class="card" id="moneyCard"><h2 id="moneyDayH">Money for ' +
        esc(satDateWords(state.routeDate)) + '</h2>' +
        '<div id="moneyBody"><p class="empty">Loading…</p></div></section>' +
      /* THE DAY, GEOGRAPHICALLY (5.0H.49).

         Directly above the route cards, because it answers a different question
         about the same plan: the cards say what happens and when, the map says
         where and in what shape. It is hidden entirely when there is nothing to
         draw — a card headed "Map" containing an apology is worse than no card. */
      '<section class="card" id="mapCard" hidden><h2 id="mapDayH">' +
        esc(satDateWords(state.routeDate)) + ' on a map</h2>' +
        '<div id="mapBody"></div></section>' +
      /* The day as the drivers will actually live it. */
      '<section class="card" id="byDriverCard"><h2 id="byDriverH">' +
        esc(satDateWords(state.routeDate)) + ', driver by driver</h2>' +
        '<div id="byDriverBody"><p class="empty">Loading…</p></div></section>' +
      '<section class="card" id="eligCard"><h2 id="eligH">Every order for ' +
        esc(satDateWords(state.routeDate)) + '</h2>' +
        '<div id="eligBody"><p class="empty">Loading…</p></div></section>' +
      '<section class="card" id="planCard"><h2 id="planHeading">Recommended plan</h2><div id="planBody"><p class="empty">Loading…</p></div></section>' +
      '<section class="card" id="dbCard"><h2 id="dbH">Day-before texts for ' +
        esc(satDateWords(state.routeDate)) + '</h2>' +
        '<div id="dbBody"><p class="empty">Loading…</p></div></section>' +
      '<details class="det"><summary>MANUAL ASSIGNMENT (only if you want to override the plan)</summary>' +
        '<div class="cols" style="margin-top:12px">' +
          /* TWO CARDS THAT SAID "Loading…" FOREVER (found 5.0H.56 continuation).
             `#unassigned` and `#board` were left behind when the day screen was
             rebuilt around `#unassignedBody` and the per-driver cards. Nothing
             has painted either of them since; `loadBoard` writes to
             `unassignedBody`, `saturdayBody`, `byDriverBody` and `whoDrives`.
             They sat inside this disclosure showing a spinner message that was
             never going to be replaced, so anyone who opened it was told the
             app was still working on something it had already finished. Both
             are gone rather than wired up, because the cards above this
             disclosure already show the same two things. */
        '</div>' +
      '</details>';

    el('routeDate').addEventListener('change', function (e) {
      setRouteDate(e.target.value, 'the date field');
    });
    el('reload').addEventListener('click', function () {
      setRouteDate(state.routeDate, 'Refresh', true);
    });
    paintDayHeadings();
    refreshDay('the day screen opened');

    /* THE STAGE CARD'S BUTTON FINISHES ITS SENTENCE HERE.

       Harlan tapped one button on Today. Whatever that button said is what
       should now be happening — not a screen full of controls with the real one
       somewhere in it. */
    var intent = state.stageIntent;
    state.stageIntent = null;
    if (intent === 'WHOS_DRIVING') { setTimeout(openAvailabilitySheet, 0); }
    else if (intent === 'PLAN') {
      /* ONE PLAN, NOT TWO (5.0H.48).
       *
       * This used to fire suggestAssignments() as well, which runs a SECOND,
       * completely separate placer — a greedy capacity walk that never calls
       * the optimizer. So one tap produced two different answers on one screen:
       * the recommended plan said two drivers while the day-by-driver cards
       * below it, drawn from that other placer's draft, showed three.
       *
       * It was a display contradiction rather than a data one — approval has
       * always committed the optimizer's plan from the plan artifact, never the
       * draft — but a screen that contradicts itself is a screen nobody can
       * trust, and Harlan had no way to know which half was about to be sent.
       *
       * PLAN SATURDAY now shows exactly one answer: the optimizer's, which is
       * also the one that gets sent. Filling a draft by hand is still available
       * as a deliberate override further down. */
      /* One tap, one planner, and the draft it writes IS the plan — so the
         summary, the route cards and the assignment board are the same day. */
      setTimeout(function () { suggestAssignments(); }, 0);
    }
  }

  /* ---------------------------------------------------------------------------
     THE SATURDAY CARD (5.0H.19, Parts 1, 8, 9, 12)

     Six questions that used to be spread over five screens, answered from the
     ONE payload the order cards below are drawn from — a header that disagreed
     with the list under it would be worse than no header at all.
     --------------------------------------------------------------------------- */
  function paintSaturday(board) {
    var host = el('saturdayBody');
    if (!host) return;
    var d = board.day || {};
    var title = el('saturdayTitle');
    if (title) {
      var dt = new Date(board.delivery_date + 'T12:00:00');
      title.textContent = isNaN(dt) ? board.delivery_date
        : dt.toLocaleDateString(undefined,
            { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
    }

    var kpi = function (label, value, cls) {
      return '<div class="kpi' + (cls ? ' ' + cls : '') + '">' +
        '<div class="kpi-label">' + esc(label) + '</div>' +
        '<div class="kpi-value">' + esc(String(value)) + '</div></div>';
    };

    /* A BLOCKER SAYS WHO, WHAT, WHY AND HOW TO FIX. Disabling a button without
       explaining it is how a person ends up tapping it twenty times. */
    var blockers = (d.blocker_list || []).map(function (b) {
      return '<div class="reread">' +
        '<strong>' + esc(b.who) + '</strong> — ' + esc(b.what) +
        '<br><span class="sub">' + esc(b.why || '') + '</span>' +
        (b.action ? '<br><strong>Fix:</strong> ' + esc(b.action) : '') +
      '</div>';
    }).join('');

    host.innerHTML =
      '<div class="kpis">' +
        kpi('Orders', d.orders || 0) +
        kpi('Scheduled', d.scheduled_revenue_display || '$0.00') +
        kpi('Drivers available', d.available_drivers || 0) +
        kpi('Barn reloads', d.reloads || 0) +
        /* The count stays, but it is no longer the only thing said about these
           customers — the list underneath names every one of them and why.
           (5.0H.24, Part 12.) */
        kpi('No driver yet', d.unassigned || 0, d.unassigned ? 'kpi--warn' : 'kpi--ok') +
        kpi('Blockers', d.blockers || 0, d.blockers ? 'kpi--warn' : 'kpi--ok') +
      '</div>' +
      /* WOOD. A standing reminder on a day that has work in it, styled as a
         note rather than a task: no button, no tick, nothing to clear. It is
         here because this is the screen Harlan is on when he decides the day is
         ready, and nowhere near the things that need him. */
      (d.wood_reminder
        ? '<p class="sub" style="margin-top:10px"><strong>' +
            esc(d.wood_reminder.heading) + '</strong> — ' +
            esc(d.wood_reminder.note) + '</p>'
        : '') +
      '<p class="sub"><strong>' + esc(d.headline || '') + '</strong>' +
        (d.at_risk_cents ? ' <span class="bad">' + esc(d.at_risk_display) +
          ' at risk.</span>' : '') + '</p>' +

      /* WHO HAS NOBODY, AND WHY (5.0H.24, Part 12).

         The card used to say "UNASSIGNED 2" in a warning colour and stop. The
         customers behind it were rendered by a different function further down
         the page, so Harlan learned that two people had a problem and then had
         to go and find out which two and work out why himself.

         Biggest money first: if only one gets fixed before Saturday, it should
         be the expensive one. */
      ((d.unassigned_list || []).length
        ? '<h3>' + esc(d.unassigned_list.length) + ' order' +
            (d.unassigned_list.length === 1 ? '' : 's') + ' need' +
            (d.unassigned_list.length === 1 ? 's' : '') + ' a driver</h3>' +
          (d.at_risk_display
            ? '<p class="sub">' + esc(d.at_risk_display) + ' of Saturday.</p>' : '') +
          d.unassigned_list.map(function (u) {
            return '<div class="reread">' +
              '<strong>' + esc(u.customer_name || 'Unnamed') + '</strong>' +
              (u.items_summary ? ' \u2014 ' + esc(u.items_summary) : '') +
              (u.amount_display ? ' \u00b7 $' + esc(u.amount_display) : '') +
              '<br><span class="sub">' + esc(u.why) + '</span><br>' +
              (u.driver_id
                ? '<div class="rowcard-actions" style="margin-top:6px">' +
                    '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
                      'data-driver="' + esc(u.driver_id) + '" data-juniors="1">ABOUT 1 JUNIOR</button>' +
                    '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
                      'data-driver="' + esc(u.driver_id) + '" data-juniors="2">ABOUT 2 JUNIORS</button>' +
                    '<button type="button" class="btn btn--primary btn--sm" ' +
                      'data-act="fix-truck" data-id="' + esc(u.driver_id) + '">FULL TRUCK SETUP</button>' +
                  '</div>'
                : '<button type="button" class="btn btn--primary btn--sm" ' +
                    'data-act="order-edit" data-id="' + esc(u.order_id) + '">' +
                    esc(u.action || 'FIX') + '</button>') +
            '</div>';
          }).join('')
        : '') +
      '<div class="rowcard-actions">' +
        '<button type="button" class="btn btn--primary btn--big" ' +
          'data-act="suggest-assignments">SUGGEST ASSIGNMENTS</button>' +
        '<button type="button" class="btn btn--dark btn--sm" ' +
          'data-act="open-availability">DRIVER AVAILABILITY</button>' +
      '</div>' +
      '<p class="sub">SUGGEST ASSIGNMENTS fills a draft. It never approves and ' +
        'never sends — you review it, change what you want, then approve the day.</p>' +
      /* Commitments the app could not read are not conflicts and not passes —
         they are words a person has to look at. */
      ((d.commitments_not_understood || []).length
        ? '<div class="note-inline"><strong>Check these promised times yourself.</strong> ' +
            esc((d.commitments_not_understood || []).map(function (u) {
              return u.customer_name + ' (\u201c' + u.text + '\u201d)'; }).join('; ')) +
            ' — the app could not turn that wording into a time.</div>'
        : '') +
      /* CAPACITY IS THE LOUDEST THING ON THIS CARD (5.0H.20, Part 5).

         "Missing input" is not something anybody can act on. A driver carrying
         real customers whose truck nobody has measured gets their name, what
         they are carrying, what it is worth, and one tap to the screen that
         fixes it. */
      ((d.needs_capacity || []).length
        ? '<h3>' + esc((d.needs_capacity || []).length) + ' truck' +
            ((d.needs_capacity || []).length === 1 ? '' : 's') + ' need capacity</h3>' +
          (d.needs_capacity_cents
            ? '<p class="sub"><strong>' + esc(d.needs_capacity_display) +
              ' needs capacity confirmation.</strong> Nothing is lost — somebody ' +
              'has to tell us what fits.</p>'
            : '') +
          (d.needs_capacity || []).map(function (c) {
            return '<div class="reread">' +
              '<strong>' + esc(c.driver_name) + '</strong> — ' + esc(c.stops) +
                ' delivery' + (c.stops === 1 ? '' : 's') + ', ' +
                esc(c.amount_display) +
              (c.demand_summary ? '<br><span class="sub">Assigned demand: ' +
                esc(c.demand_summary) + '</span>' : '') +
              '<br><span class="sub">' + esc(c.what) + '</span><br>' +
              /* THE FIX IS ON THE BLOCKER, NOT BEHIND IT (5.0H.22, Part 11).

                 This offered one button that opened a truck research form —
                 type, size, bed dimensions, an evidence dropdown — while the
                 thing standing between Harlan and sending Saturday was one
                 number he already knew. The answer belongs where the problem
                 is stated. FULL TRUCK SETUP is still there for when the real
                 details are worth recording. */
              '<span class="sub">Say what you know it can carry. Recorded as your estimate, not a measurement.</span>' +
              '<div class="rowcard-actions" style="margin-top:6px">' +
                '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
                  'data-driver="' + esc(c.driver_id) + '" data-juniors="1">ABOUT 1 JUNIOR</button>' +
                '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
                  'data-driver="' + esc(c.driver_id) + '" data-juniors="2">ABOUT 2 JUNIORS</button>' +
                '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
                  'data-driver="' + esc(c.driver_id) + '" data-juniors="3">ABOUT 3 JUNIORS</button>' +
                '<button type="button" class="btn btn--primary btn--sm" ' +
                  'data-act="fix-truck" data-id="' + esc(c.driver_id) + '">' +
                  'FULL TRUCK SETUP</button>' +
              '</div>' +
            '</div>';
          }).join('')
        : '') +

      /* Somebody dropped out after the draft was built. */
      ((d.blocker_list || []).some(function (b) { return b.kind === 'AVAILABILITY'; })
        ? '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--dark" data-act="suggest-reassignment">' +
              'SUGGEST REASSIGNMENT</button>' +
          '</div>'
        : '') +

      (blockers
        ? '<h3>Before this day can be sent</h3>' +
          (d.time_conflicts
            ? '<p class="sub">' + esc(d.commitment_basis || '') + '</p>' : '') +
          blockers
        : (d.can_approve
            /* A GOOD STATE IN A QUIET VOICE. This sat in the red-tinted panel the
               app uses for "read this and fix it", so a day with nothing wrong
               opened with what looked like an alarm. */
            ? '<p class="sub"><strong>Nothing is blocking this day.</strong></p>'
            : ''));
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

  /* THE DAY AS THE OPERATOR ARRANGED IT.
   *
   * No expected arrival, no expected finish, no reload time — not because they
   * would be hard to produce, but because nobody has produced them. A hand-made
   * arrangement has not been through the scheduler, and carrying over times
   * from the plan it replaced would measure one day against a schedule for a
   * different one. The customers, the wood, the money and the promises are all
   * real and are all here; the clock is the one thing this screen does not know
   * and does not pretend to. */
  function arrangementHtml(arranged, board) {
    var driverById = {};
    (board.drivers || []).forEach(function (d) { driverById[d.driver_id] = d; });

    return Object.keys(arranged).map(function (driverId) {
      var mine = arranged[driverId];
      var d = driverById[driverId] || {};
      var name = d.driver_name || (mine[0] && mine[0].assigned_driver_name) || 'Unnamed driver';
      var approved = mine.some(function (o) { return o.state === 'APPROVED'; });
      var revenue = mine.reduce(function (n, o) {
        return n + (Number(o.amount_due_cents) || 0); }, 0);
      var loads = d.loads_needed || 1;

      var fitLine;
      if (d.capacity_juniors === null || d.capacity_juniors === undefined) {
        fitLine = '<div class="reread"><strong>Truck capacity unknown.</strong> ' +
          'Nothing here can say whether this fits. ' +
          '<strong>Fix:</strong> record what actually fits on that truck.</div>';
      } else {
        fitLine = '<p class="sub">Truck holds about ' + esc(juniors(d.capacity_juniors)) +
          ' Juniors · ' + esc(loads) + (loads === 1 ? ' load' : ' loads') + '.</p>';
      }

      /* Where the reload falls in an arrangement nobody has scheduled: the same
         capacity walk the server does at commit, so the draft and the approved
         day cannot disagree about which trip a customer is on. */
      var used = 0, band = 1, rows = '';
      mine.forEach(function (o, i) {
        var cap = d.capacity_juniors;
        if (cap && used > 0 && used + o.junior_equivalents > cap + 0.0001) {
          band += 1; used = 0;
          rows += '<div class="leg leg--reload"><strong>BARN RELOAD</strong> ' +
            '<span class="sub">then load ' + band + ' of ' + loads + '</span></div>';
        }
        used += o.junior_equivalents;
        rows +=
          '<div class="rowcard">' +
            '<div class="rowcard-main">' +
              '<strong>' + (i + 1) + '. ' + esc(o.customer_name) + '</strong> ' +
              (o.time_commitment
                ? '<span class="pill pill--warn">' +
                    esc(promiseWords(o.time_commitment)) + '</span>' : '') +
              '<div class="sub">' + esc(o.items_summary || '') + ' · $' +
                esc(((Number(o.amount_due_cents) || 0) / 100).toFixed(2)) + '</div>' +
            '</div>' +
            (approved || !o.stop_id ? ''
              : '<div class="rowcard-actions">' +
                  '<button type="button" class="btn btn--ghost btn--sm" ' +
                    'data-act="stop-earlier" data-id="' + esc(o.stop_id) + '">EARLIER</button>' +
                  '<button type="button" class="btn btn--ghost btn--sm" ' +
                    'data-act="stop-later" data-id="' + esc(o.stop_id) + '">LATER</button>' +
                  '<button type="button" class="btn btn--quiet btn--sm" ' +
                    'data-act="assign-open" data-id="' + esc(o.order_id) + '">MOVE</button>' +
                '</div>') +
          '</div>';
      });

      return '<div class="card">' +
        '<div class="card-head"><h3>' + esc(name) + '</h3>' +
          (approved ? '<span class="pill pill--ok">APPROVED</span>'
                    : '<span class="pill">YOUR ARRANGEMENT</span>') + '</div>' +
        '<p class="sub">' + mine.length + ' deliver' + (mine.length === 1 ? 'y' : 'ies') +
          ' · $' + esc((revenue / 100).toFixed(2)) + '</p>' +
        fitLine + rows +
      '</div>';
    }).join('') +
    /* WHY THERE ARE NO TIMES HERE.
     *
     * Careful with the wording: this is not always Harlan's doing. Running
     * SUGGEST ASSIGNMENTS on a day that already has a draft keeps what is
     * already placed, so the arrangement can differ from what the planner would
     * produce from scratch without anybody having moved a thing. Blaming him
     * for it would be a small lie in the same family as the ones this pass
     * removed. What is true either way is that THESE stops, in THIS order, have
     * not been through the scheduler. */
    '<p class="sub">These stops are not the arrangement HSF\u2019s planner would ' +
    'build from scratch, so nothing here has worked out what time the driver ' +
    'reaches anybody. SEE THE RECOMMENDED PLAN shows the planner\u2019s version ' +
    'with its times. APPROVE &amp; SEND is what checks capacity, loads and ' +
    'promised times.</p>';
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
      mapUnavailable(host, card,
        'No street map is configured. The route list below is still current.');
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

  function paintByDriver() {
    var host = el('byDriverBody');
    if (!host) return;

    /* ONE PLAN, ONE VIEW MODEL (5.0H.48B, Part 4).
     *
     * These cards used to be drawn from the assignment board and to work out
     * the rest for themselves: they summed service minutes and called the
     * total "work", they walked junior-equivalents against a truck capacity to
     * guess where the reload fell, and they looked the driver's name up in the
     * availability roster — printing the literal word "Driver" whenever that
     * lookup missed. Three independent re-derivations of a day the planner had
     * already worked out exactly.
     *
     * Everything here now comes from plan.route_view, which the server builds
     * from the canonical plan in _lib/route-view.mjs. This function LAYS OUT a
     * day. It does not compute one. The board is consulted for exactly two
     * things a plan does not carry: the stop id an EARLIER/LATER control acts
     * on, and whether the day has been approved. */
    var view = state.plan && state.plan.route_view;
    var board = state.board || {};

    /* driver_id → that driver's board row, for the two facts a route card
       needs from the board rather than from the plan: whether the new route
       has reached their phone, and how long it has been waiting. */
    var boardDriver = {};
    (board.drivers || []).forEach(function (r) { boardDriver[r.driver_id] = r; });

    /* order_id → the two board facts a route card needs. */
    var boardBy = {};
    var arranged = {};
    (board.orders || []).forEach(function (o) {
      boardBy[o.order_id] = { stop_id: o.stop_id || null, state: o.state, order: o };
      if (o.assigned_driver_id && o.state !== 'CANCELED') {
        if (!arranged[o.assigned_driver_id]) arranged[o.assigned_driver_id] = [];
        arranged[o.assigned_driver_id].push(o);
      }
    });
    Object.keys(arranged).forEach(function (k) {
      arranged[k].sort(function (a, b) {
        return (a.stop_sequence || 0) - (b.stop_sequence || 0); });
    });

    /* WHOSE DAY IS THIS? (5.0H.48B, Part 4.)
     *
     * Two things can be true of a Saturday at once: what HSF's planner would
     * do, and what the Operator has actually arranged on the board. They are
     * the same thing after SUGGEST ASSIGNMENTS and they stop being the same the
     * moment somebody moves a stop by hand.
     *
     * These cards are the day that will be SENT, so they follow the
     * arrangement. When the arrangement is the planner's own answer, the
     * planner's schedule belongs to it and the card shows the expected times,
     * the loads and the reload. When it is not — when Harlan has moved somebody
     * — showing those times anyway would be describing one day with another
     * day's clock, which is the exact class of quiet lie this pass exists to
     * remove. So the card shows what he arranged, and says plainly that nobody
     * has worked out the times for it yet.
     */
    var sameDay = !!view && view.drivers.length === Object.keys(arranged).length &&
      view.drivers.every(function (d) {
        var mine = arranged[d.driver_id];
        if (!mine || mine.length !== d.stops.length) return false;
        var planIds = d.stops.map(function (s) { return s.order_id; }).sort();
        var boardIds = mine.map(function (o) { return o.order_id; }).sort();
        return planIds.every(function (id, i) { return id === boardIds[i]; });
      });

    if (!Object.keys(arranged).length && (!view || !view.drivers.length)) {
      host.innerHTML = '<p class="empty">Nobody is carrying anything on this day yet. ' +
        'Tap SUGGEST ASSIGNMENTS.</p>';
      return;
    }

    if (!sameDay) { host.innerHTML = arrangementHtml(arranged, board); return; }

    host.innerHTML = view.drivers.map(function (d) {
      var approved = d.stops.some(function (s) {
        var b = boardBy[s.order_id]; return b && b.state === 'APPROVED'; });

      /* THE HEADLINE, IN THE ORDER A PERSON ASKS IT.
         Who, how many customers, what it is worth, when the day runs, and what
         the day COSTS — which is paid time, never service time. */
      /* DID THE ROUTE REACH HIM? (5.0H.57, Parts 40-41.)
       *
       * After SEND CHANGE this is the only question Harlan has, and the card
       * could not answer it — APPROVED meant "the server approved it", not
       * "the driver has it". A change with a customer's promised time in it is
       * worth nothing sitting on a server.
       *
       * Four words, no sync vocabulary. WORKING FROM IT is the only one that
       * means the new route is being driven; ON THEIR PHONE, WAITING is the app
       * correctly holding an update until he finishes the customer he is with,
       * and should read as reassurance rather than silence. */
      var dl = (boardDriver[d.driver_id] || {}).route_delivery || null;
      var dlPill = '';
      if (approved && dl && dl.state) {
        var tone = dl.state === 'WORKING FROM IT' ? 'pill--ok'
          : dl.state === 'ON THEIR PHONE, WAITING' ? 'pill--assigned'
          : dl.needs_a_call ? 'pill--bad' : 'pill--warn';
        dlPill = '<span class="pill ' + tone + '">' + esc(dl.state) + '</span>';
      }

      var head =
        '<div class="card-head"><h3>' + esc(d.driver_name || 'Unnamed driver') + '</h3>' +
          (approved ? '<span class="pill pill--ok">APPROVED</span>'
                    : '<span class="pill">DRAFT</span>') + dlPill + '</div>' +
        /* THE ONE OBLIGATION, and only when silence has actually gone on too
           long. A driver between two stops is unreachable for a few minutes by
           design; an app that says CALL HIM after ninety seconds teaches
           people to ignore it. */
        (dl && dl.needs_a_call
          ? '<div class="reread reread--act"><strong>' +
              esc(String(d.driver_name || 'This driver').split(' ')[0]) +
              ' has not got the new route.</strong> It was sent ' +
              esc(String(dl.waited_minutes || 0)) + ' minutes ago and his phone has not ' +
              'taken it. Ring him or text him.</div>'
          : '') +
        '<p class="sub sub--lead">' + d.deliveries + ' deliver' + (d.deliveries === 1 ? 'y' : 'ies') +
          ' · ' + esc(d.revenue_display || '') +
          (d.route_start && d.route_end
            ? ' · ' + esc(d.route_start) + '–' + esc(d.route_end) : '') +
        '</p>' +
        /* PAID TIME AND SERVICE TIME, NAMED APART (Part 16).

           "about 3h 45m of work" was the sum of the customers' service minutes
           and nothing else — no loading, no driving, no waiting, no reload, no
           trip home. It was a third of the day, on the line a person reads to
           judge what the day costs. Both numbers are here now and each says
           what it is. */
        /* HOW LONG IS THIS DAY? (5.0H.73)

           The owner asked, in a text message: "There r 4 orders this Sat.
           Should that take approximately 8 hours? If so, let me know and I will
           check w Alton to make sure he can do all of them."

           He should not have to ask anybody. HSF has computed the whole thing
           — the loading, the driving, the service at each customer, the reload
           and the trip home — and it was written on the line below as a
           sentence about paid time, which is the accounting word for it, not
           the thing a person wants to know before they ring a teenager.

           So the day now leads with what he actually needs to say on the phone:
           how many deliveries, how many loads, how long, and between which two
           times. The line underneath keeps the paid-time breakdown, because
           what the day costs is a different question and still has to be
           answerable. */
        '<p class="dayshape">' +
          '<strong>' + esc(d.stop_count || (d.stops || []).length) + ' ' +
            ((d.stop_count || (d.stops || []).length) === 1 ? 'delivery' : 'deliveries') +
            '</strong>' +
          (d.loads ? ' · ' + esc(d.loads) + (d.loads === 1 ? ' load' : ' loads') : '') +
          (d.paid_display ? ' · about ' + esc(d.paid_display) : '') +
          (d.route_start && d.route_end
            ? '<br>' + esc(d.route_start) + ' to ' + esc(d.route_end)
            : '') +
        '</p>' +
        '<p class="sub">' +
          '<strong>' + esc(d.paid_display || '—') + '</strong> expected paid time' +
          (d.service_display ? ' · ' + esc(d.service_display) + ' of it with customers' : '') +
        '</p>';

      /* THE FIT. One line when nothing is wrong; a repair when something is. */
      var fitLine;
      if (d.capacity_juniors === null || d.capacity_juniors === undefined) {
        fitLine = '<div class="reread"><strong>Truck capacity unknown.</strong> ' +
          'Nothing here can say whether this fits. ' +
          '<strong>Fix:</strong> record what actually fits on that truck.</div>';
      } else {
        fitLine = '<p class="sub">Truck holds about ' + esc(juniors(d.capacity_juniors)) +
          ' Juniors · ' + esc(d.loads) + (d.loads === 1 ? ' load' : ' loads') + '.</p>';
      }

      /* THE ROUTE, IN THE ORDER IT HAPPENS.

         A RELOAD IS ORDINARY WORK (Part 12). It used to be drawn in the same
         red panel the app uses for "you must read this and fix it", so a
         perfectly normal second trip to the barn — the thing that lets one
         driver serve ten customers — looked like something had gone wrong. It
         is a step on the route now, with the times the scheduler already knew:
         when the truck is back and when it leaves again. It becomes an
         exception only when it actually is one. */
      var rows = (d.segments || []).map(function (seg) {
        var header = seg.is_reload
          /* WHERE THIS RELOAD HAPPENS, AND THE ONE TAP THAT CHANGES IT.

             The barn unless Harlan said otherwise, and when he has, the card
             carries the obligation he took on with it — the driver will be
             standing there at that time whether or not the wood is. */
          ? '<div class="leg leg--reload"><div class="leg-main">' +
              '<strong>' + (seg.at_home_base ? 'BARN RELOAD' : 'RELOAD · ' + esc(seg.location)) +
              '</strong>' +
              (seg.reload_line ? ' <span class="sub">' + esc(seg.reload_line) + '</span>' : '') +
              '</div>' +
              (approved ? '' : '<button type="button" class="btn btn--ghost btn--xs" ' +
                'data-act="reload-where" data-id="' + esc(d.driver_id + '|' + seg.load_number) +
                '">CHANGE</button>') +
            '</div>' +
            (seg.owner_brings_wood
              ? '<div class="task-inline"><strong>You bring this load.</strong> ' +
                esc(String(d.driver_name).split(' ')[0]) + ' there ~' +
                esc(seg.loading_starts || '—') + '.</div>'
              : '')
          : '<div class="leg"><strong>LOAD ' + seg.load_number + ' of ' + seg.load_of +
              '</strong>' + (seg.leaves ? ' <span class="sub">leaves ' + esc(seg.leaves) +
              '</span>' : '') + '</div>';

        return header + seg.stops.map(function (s) {
          var b = boardBy[s.order_id] || {};
          /* WHAT THE PLAN EXPECTS, BESIDE WHAT THE CUSTOMER WAS PROMISED.

             The screen showed "8-10" and stopped there, so the one question
             Harlan actually has — does this plan meet it? — could only be
             answered by opening the order and doing the arithmetic. Both times
             are here, and a promise the plan does not keep is marked. */
          var promise = '';
          if (s.time_commitment) {
            var kept = s.keeps_promise;
            /* A kept promise is information, not an alarm: plain pill. Only a
               promise the plan misses is coloured, so it can be seen. */
            promise = '<span class="pill' + (kept === false ? ' pill--bad' : '') + '">' +
              esc(promiseWords(s.time_commitment)) +
              (kept === false ? ' — PLAN MISSES THIS' : '') + '</span>';
          }
          /* ONE LINE PER CUSTOMER (5.0H.49C, Part 23).

             Every stop used to be a card with three buttons on it, so a
             five-customer route was five cards and fifteen buttons before a
             person had read a single time. The controls are still here and
             still work — they appear when the row is tapped, which is the
             moment somebody actually wants to move something. A day that
             needs no changes is read, not operated. */
          return '<div class="stoprow' + (approved || !b.stop_id ? '' : ' stoprow--editable') +
              '" data-act="stop-toggle" data-id="' + esc(s.order_id) + '">' +
            '<div class="stoprow-seq">' + s.stop_sequence + '</div>' +
            '<div class="stoprow-main">' +
              '<div class="stoprow-name"><strong>' + esc(s.customer_name) + '</strong> ' + promise + '</div>' +
              '<div class="sub">' +
                (s.expected_window ? '<strong>' + esc(s.expected_window) + '</strong> · ' : '') +
                esc(s.package_label || '') + ' · ' + esc(s.amount_display || '') +
              '</div>' +
            '</div>' +
            (approved || !b.stop_id ? ''
              : '<div class="stoprow-actions" hidden>' +
                  '<button type="button" class="btn btn--ghost btn--xs" ' +
                    'data-act="stop-earlier" data-id="' + esc(b.stop_id) + '">EARLIER</button>' +
                  '<button type="button" class="btn btn--ghost btn--xs" ' +
                    'data-act="stop-later" data-id="' + esc(b.stop_id) + '">LATER</button>' +
                  '<button type="button" class="btn btn--quiet btn--xs" ' +
                    'data-act="assign-open" data-id="' + esc(s.order_id) + '">MOVE</button>' +
                '</div>') +
          '</div>';
        }).join('');
      }).join('');

      return '<div class="card" data-driver="' + esc(d.driver_id) + '">' +
        head + fitLine + rows + '</div>';
    }).join('') +
    /* WHERE THE TIMES CAME FROM. ONCE, for the whole day (Part 12, and the six
       identical road warnings of 5.0H.48). */
    /* THE FOOTER MUST AGREE WITH THE MAP ABOVE IT. The plan reports its basis
       as REAL_ROAD_DATA (or ROAD_NETWORK on older plans); this checked for one
       spelling and printed "there is no map in this" under a map drawn on real
       roads. Found by reading a screenshot. */
    (view.travel_basis
      ? '<p class="sub sub--quiet">' +
        (/ROAD/.test(String(view.travel_basis))
          ? 'Times use real road distances; no traffic.'
          : 'Times are estimates; no traffic.') + '</p>'
      : '');
  }

  /* ---------------------------------------------------------------------------
     THIS DAY'S MONEY (5.0H.18, Part 3)

     Three things, in the order the Operator needs them:

       what the day is worth;
       what is at risk, with the dollars, the cause and the one repair;
       what it costs in driver wages — labelled, every time, as revenue after
       estimated Driver wages and never as profit, because driver wages are the
       only cost this system can account for.

     The refusals are as important as the figures. A wage number for a day where
     one driver has not recorded their loads would be a partial total presented
     as a whole one, so the day figure is withheld and says why.
     --------------------------------------------------------------------------- */
  function loadDayEconomics() {
    var body = el('moneyBody');
    if (!body) return;
    /* A SLOW ANSWER FOR YESTERDAY MUST NOT PAINT OVER TODAY (5.0H.19).

       Only the board request had a generation guard. A slow money, plan or
       day-before response could land after the Operator changed Saturday and
       repaint one day's figures beside another day's cards. The date the
       request was made for is captured and checked before anything is drawn. */
    var forDate = state.routeDate;
    api('/operator/day-economics?date=' + encodeURIComponent(forDate))
      .then(function (d) {
        if (state.routeDate !== forDate) return;
        stampDate('#moneyCard', forDate);
        body.innerHTML = dayEconomicsHtml(d);
      })
      .catch(function (err) {
        if (state.routeDate !== forDate) return;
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

  /* What the engine did not know, said plainly and before the approve button.
     An empty list renders nothing — a reassuring "all inputs present" banner on
     a day that happens to have no orders would be its own kind of lie. */
  function missingInputsHtml(items) {
    if (!items || !items.length) return '';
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

  function eligOrderCard(o, category) {
    /* The package lines, never the MIXED projection. If an order has lines
       they are what is shown; the legacy single package is the fallback for
       orders that predate 0018. */
    var pkgLine = o.items_summary
      ? String(o.items_summary).replace(/x(\d+)/g, ' × $1').replace(/@/g, ', ')
      : (o.package || 'No package recorded');
    /* The service already computed the effective date and, for an order on
       another day, which day that is. Say it in those words rather than
       re-deriving it here — one implementation of "when is this for". */
    var why = o.other_date ? 'Dated for ' + o.other_date
      : (o.effective_date ? 'For ' + o.effective_date : 'No date on the order');
    var canMove = category === 'ON_ANOTHER_DATE' || category === 'DATE_NEEDED';
    return '<div class="eligrow">' +
      '<div class="eligrow-main">' +
        '<strong>' + esc(o.customer_name || 'Unnamed') + '</strong>' +
        '<p class="sub">' + esc(pkgLine) +
          (o.junior_equivalents !== undefined && o.junior_equivalents !== null
            ? ' · ' + esc(String(o.junior_equivalents)) + ' Juniors of wood' : '') + '</p>' +
        '<p class="sub">' + esc(why) + '</p>' +
        (o.action ? '<p class="eligrow-blocker">' + esc(o.action) + '</p>' : '') +
      '</div>' +
      '<div class="eligrow-act">' +
        (canMove
          ? '<button type="button" class="btn btn--primary btn--sm" data-act="order-move" ' +
              'data-id="' + esc(o.order_id) + '">MOVE TO THIS DATE</button>'
          : '') +
        '<button type="button" class="btn btn--quiet btn--sm" data-act="order-edit" ' +
          'data-id="' + esc(o.order_id) + '">OPEN</button>' +
      '</div>' +
    '</div>';
  }

  function renderEligibility(elig) {
    var box = el('eligBody');
    if (!box) return;
    if (!elig) { box.innerHTML = '<p class="empty">No eligibility information for this date.</p>'; return; }

    var blockers = (elig.day_blockers || []).map(function (b) {
      /* A blocker that names a driver and a truck problem gets the repair
         action attached to it, so the answer to "why is Saturday blocked" and
         the fix for it are the same tap. */
      var fixable = b.driver_id &&
        (b.kind === 'DRIVER_HAS_NO_TRUCK' || b.kind === 'TRUCK_CAPACITY_UNKNOWN');
      return '<div class="blocker">' +
        '<strong>' + esc(b.what) + '</strong>' +
        '<p class="sub">' + esc(b.why) + '</p>' +
        '<p class="sub"><em>' + esc(b.who) + '</em></p>' +
        '<p class="sub">' + esc(b.action) + '</p>' +
        (fixable
          ? '<button type="button" class="btn btn--dark btn--sm" data-act="fix-truck" ' +
            'data-id="' + esc(b.driver_id) + '">' +
            (b.kind === 'DRIVER_HAS_NO_TRUCK' ? 'ADD THIS TRUCK' : 'RECORD CAPACITY') +
            '</button>'
          : '') +
      '</div>';
    }).join('');

    var total = 0;
    var sections = CATEGORY_ORDER.map(function (key) {
      var rows = ((elig.categories || {})[key] || []);
      if (!rows.length) return '';
      /* Completed and cancelled are history: shown, collapsed, never counted
         as work waiting. */
      var quiet = CATEGORY_COPY[key].tone === 'quiet';
      if (!quiet) total += rows.length;
      var meta = CATEGORY_COPY[key];
      var inner = rows.map(function (o) { return eligOrderCard(o, key); }).join('');
      return quiet
        ? '<details class="det"><summary>' + esc(meta.title) + ' (' + rows.length + ')</summary>' +
            inner + '</details>'
        : '<div class="eligsec eligsec--' + meta.tone + '">' +
            '<h3>' + esc(meta.title) + ' <span class="eligcount">' + rows.length + '</span></h3>' +
            '<p class="sub">' + esc(meta.says) + '</p>' + inner +
          '</div>';
    }).join('');

    box.innerHTML =
      (blockers ? '<div class="blockers"><h3>Before this day can be planned</h3>' +
        blockers + '</div>' : '') +
      (sections || '<p class="empty">No orders are waiting for this date.</p>') +
      '<p class="sub">' + total + ' order' + (total === 1 ? '' : 's') +
        ' waiting on this date. Every active order appears exactly once.</p>';
  }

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

  /* SUGGEST PLAN — one action, the existing planner (5.0H.12, Gate 2).

     Deliberately NOT a second planner. It re-runs the same authoritative
     /operator/plan the approval path verifies against, so what the Operator
     reads is what approval will check. A separate "suggestion engine" would be
     a second source of truth for the same question, which is how the capacity
     contradiction in finding B happened in the first place. */
  function suggestPlan() {
    var box = el('planBody');
    if (box) box.innerHTML = '<p class="empty">Working out the day…</p>';
    state.planSource = 'OPTIMIZER';
    loadPlan('OPTIMIZER');
    var card = el('planCard');
    if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
            (p.entered_at ? ' on ' + esc(String(p.entered_at).slice(0, 10)) : '') + '.</p>'
          : '<p class="sub">Nothing has been recorded for this truck yet.</p>') +
        '<p class="note-inline"><strong>' + esc(p.strength || 'Unknown — nothing has been recorded.') +
          '</strong></p>' +

        /* THE QUICK ANSWER, BEFORE THE LONG FORM (5.0H.22, Part 9).

           Everything below this is a research task: truck type, bed dimensions,
           stacking method, an evidence dropdown. All of it is worth having and
           none of it is what stops Harlan on a Saturday morning. What stops him
           is one truck with no capacity on a day he is trying to send, and what
           he actually knows is "that one can take a Junior".

           So that answer is available in one tap, at the top, and it is recorded
           honestly as HIS estimate — not as something anyone measured. A day can
           then be sent, and the real evidence can arrive later from a load that
           actually happened. */
        '<div class="note-inline"><strong>Know this already?</strong><br>' +
          '<span class="sub">What do you know this truck can safely handle on a ' +
          'delivery? This is recorded as your estimate, not as a measurement.</span>' +
          '<div class="rowcard-actions" style="margin-top:8px">' +
            '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
              'data-driver="' + esc(driverId) + '" data-juniors="1">ABOUT 1 JUNIOR</button>' +
            '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
              'data-driver="' + esc(driverId) + '" data-juniors="2">ABOUT 2 JUNIORS</button>' +
            '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
              'data-driver="' + esc(driverId) + '" data-juniors="3">ABOUT 3 JUNIORS</button>' +
          '</div>' +
        '</div>' +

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
        selectHtml('t_ev', 'How much fits — what do we actually know?', p.capacity_evidence,
          [{ value: 'UNKNOWN', label: 'UNKNOWN — nobody has measured it' },
           { value: 'ESTIMATED', label: 'ESTIMATED — worked out, not yet seen' },
           { value: 'OBSERVED', label: 'OBSERVED — this is what actually fit' }]) +
        fieldHtml('t_cap', 'Juniors it holds', p.capacity_juniors,
          { inputmode: 'decimal' }) +
        fieldHtml('t_note', 'What is that based on?', p.evidence_note,
          { textarea: true, rows: 2 }) +
        '<p class="sub">UNKNOWN is a real answer. It is better than a number nobody ' +
          'can stand behind — you can still put customers with this driver, and ' +
          'the day cannot be SENT until somebody records what fits.</p>' +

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
          return api('/operator/trucks', { method: 'POST', body: {
            driver_id: driverId,
            year: val('t_year') || null, make: val('t_make') || null,
            model: val('t_model') || null, trim: val('t_trim') || null,
            cab_style: val('t_cab') || null, bed_description: val('t_bed') || null,
            truck_type: val('t_type') || null, truck_size: val('t_size') || null,
            stacking_method: val('t_stack') || null, cover_method: val('t_cover') || null,
            bed_length_in: val('t_len') || null, bed_width_in: val('t_wid') || null,
            side_height_in: val('t_side') || null,
            capacity_evidence: val('t_ev') || 'UNKNOWN',
            capacity_juniors: val('t_cap') || null,
            evidence_note: val('t_note') || null
          } }).then(function (res) {
            toast(res.readiness && res.readiness.ready
              ? 'Saved — this truck can be planned with'
              : 'Saved — capacity is still unknown');
            /* The whole day's blockers change the moment a truck is recorded,
               so the workspace refreshes rather than waiting for a reload. */
            loadPlan();
            loadBoard();
            loadDayEconomics();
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
      body += '<p class="sub">Deliveries already made stay made. Sending this gives ' +
        'the drivers a new version to accept.</p>' +
        '<button type="button" class="btn btn--primary" data-act="repair-approve">' +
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
    } }).then(function () {
      closeSheet();
      toast('Sent. The drivers get the new version on their next signal.');
      loadPlan();
      loadMap();
    }).catch(function (e) {
      /* A REFUSAL IS AN ANSWER, and the server's refusals carry the reason.
         "This plan cannot be approved as it stands" on its own sends a person
         looking; the problems list says what to fix. */
      if (!line) return;
      line.hidden = false;
      var detail = (e && e.problems) || (e && e.data && e.data.problems) || null;
      line.textContent = String((e && e.message) || e) +
        (detail && detail.length
          ? ' — ' + detail.map(function (p) {
              return String(p.what || p.message || p.kind || p);
            }).join('; ')
          : '');
    });
  }

  function loadPlan(source) {
    var wanted = source || state.planSource || 'OPTIMIZER';
    state.planSource = wanted;
    /* THE PLAN HAD NO GUARD EITHER (found 5.0H.56 continuation, Item 1).

       `loadDayEconomics` carries a comment saying the money, plan and
       day-before loaders all capture the date they asked about. The money one
       does. Neither of the other two did — and the plan is the card that
       matters most, because it is the one Harlan reads before APPROVE & SEND.
       A plan for the previous Saturday painted under this Saturday's heading is
       the worst version of the date contradiction: not a wrong word, a wrong
       set of customers on a screen whose next button dispatches drivers. */
    var forDate = state.routeDate;
    var q = '/operator/plan?date=' + encodeURIComponent(forDate) +
      (wanted === 'MANUAL' ? '&source=MANUAL' : '');
    api(q).then(function (d) {
      if (state.routeDate !== forDate) return;
      stampDate('#planCard', forDate);
      stampDate('#eligCard', forDate);
      /* THE WHOLE ENVELOPE, NOT JUST THE PLAN.

         This stored `d.plan` alone, so `plan_id`, `input_hash`,
         `plan_fingerprint` and the eligible order set were thrown away the
         instant they arrived — and APPROVE & SEND then posted an approval the
         server correctly refused. The button had been shipped broken: the API
         was tested directly and the function that calls it never was. */
      state.planEnvelope = d;
      state.plan = d.plan;
      /* The route cards are drawn from the plan's view model, so they repaint
         when the plan arrives as well as when the board does — whichever of the
         two requests finishes second draws the complete picture. */
      paintByDriver();
      renderEligibility(d.eligibility);
      var topHtml = (d.top_drivers || []).map(function (t) {
        return '<div class="rank"><div class="rank-num">' + t.position + '</div><div>' +
          '<b>' + esc(t.driver_name) + '</b> ' +
          (t.data_confidence === 'LIMITED_HISTORY' ? '<span class="lowdata">LIMITED HISTORY</span>' : '') +
          '<p class="sub">' + esc(t.reason) + '</p>' +
          '<p class="sub">Basis: ' + esc(t.evidence_basis) + '</p>' +
        '</div></div>';
      }).join('');

      if (!d.plan) {
        el('planBody').innerHTML =
          (state.planSource === 'MANUAL'
            ? '<div class="planswitch planswitch--manual"><div><strong>YOUR ARRANGEMENT</strong><br>' +
              '<span class="sub">Nothing is arranged for this day yet. Assign stops on the board ' +
              'below, then come back here.</span></div>' +
              '<button type="button" class="btn btn--quiet btn--sm" data-act="plan-source" ' +
              'data-id="OPTIMIZER">SHOW HSF\u2019S DRAFT</button></div>'
            : '') +
          '<div class="note"><p class="sub"><strong>No plan yet.</strong> ' + esc(d.reason || '') + '</p></div>' +
          (d.coverage ? '<p class="sub">Accepted ' + d.coverage.accepted + ' · pending ' + d.coverage.pending +
            ' · declined ' + d.coverage.declined + ' of ' + d.coverage.drivers_on_file + ' drivers</p>' : '') +
          (topHtml ? '<h3 style="margin-top:12px">Top drivers for this day</h3>' + topHtml : '');
        return;
      }

      var pl = d.plan;

      /* This exact plan has already been committed if the last commit on file
         was made from the same inputs. Comparing the INPUT HASH rather than a
         local flag is what makes it true on a second phone. */
      /* Asked of the server, which compares the current ARRANGEMENT to what was
         committed. Comparing input hashes here could never work: approving
         changes the route state, which the hash deliberately covers. */
      /* CHANGING A DAY THAT HAS BEEN SENT (5.0H.51, Part 7).
       *
       * The committed plan is authority: reading the screen, refreshing it,
       * opening the map, a location update and a completed delivery all leave
       * who-carries-whom exactly as it was sent. That is the whole point of the
       * committed read.
       *
       * But a Saturday does change. A driver wakes up ill; a customer moves
       * their window; an order arrives at ten past nine. The server notices
       * those and says so — once, here — and offers the one deliberate act that
       * can move a customer: build a new plan, look at it, send it. Nothing on
       * this screen can move anybody by accident, and nothing changes until the
       * new version is approved.
       *
       * When nothing has changed this renders one quiet line, because a sent
       * day that is going fine should not be offering to be rebuilt. */
      /* SATURDAY CHANGED, AND HERE IS THE CHANGE (5.0H.57, Parts 29-31).
       *
       * This card used to say what had happened and offer BUILD THE CHANGE.
       * That tap bought Harlan nothing: a proposal moves no customer, tells no
       * driver anything, and writes nothing a person has not approved. He was
       * being asked to authorise a calculation.
       *
       * So the change is already worked out by the time he reads this, and
       * what the card shows is the ANSWER — who takes the new customer, where
       * in their day, whether it needs a trip back to the barn, and what it
       * costs in paid minutes. SEND is still his, and it is still the only
       * thing that changes anything.
       *
       * ONE CARD FOR ONE THING. Two new orders, a completed delivery and a
       * stale plan are one event — "Saturday changed" — not four notifications
       * about the same Saturday. */
      function repairHtml(d) {
        var rep = d.repair || { needed: false, reasons: [] };
        var sum = d.repair_summary || null;
        var placed = (sum && sum.placed) || [];
        var refused = (sum && sum.refused) || [];

        if (!rep.needed && !placed.length && !refused.length) {
          return '<p class="sub">Nothing has changed since this went out. ' +
            '<button type="button" class="linkbtn" data-act="plan-repair">Change the day</button></p>';
        }

        /* WHAT HAPPENED — the specifics, not a count of them.
         *
         * The first version of this card summarised the reasons into "1 change"
         * and rendered the recommendation. That lost the sentence Harlan most
         * needs: "Repair Driver can no longer drive this day". A driver
         * withdrawing and a customer ordering late both arrive here, and they
         * are not the same news. The counts are a headline; the reasons are the
         * story, and both belong. */
        var headline = [];
        if (placed.length) {
          headline.push(placed.length === 1 ? '1 new order' : placed.length + ' new orders');
        }
        /* DELIVERED AND CANCELLED, COUNTED APART. `done_count` is both — they
           are both immutable and neither may be moved — and printing it as
           "2 deliveries done" told Harlan wood had gone out to a customer who
           had rung up and cancelled. */
        var delivered = sum && sum.delivered_count !== undefined
          ? sum.delivered_count : (sum ? sum.done_count : 0);
        if (delivered) {
          headline.push(delivered === 1 ? '1 delivery done' : delivered + ' deliveries done');
        }
        if (sum && sum.cancelled_count) {
          headline.push(sum.cancelled_count === 1 ? '1 cancelled'
            : sum.cancelled_count + ' cancelled');
        }
        if (sum && sum.en_route_count) {
          headline.push(sum.en_route_count === 1 ? '1 driver on the way to somebody'
            : sum.en_route_count + ' drivers on the way to somebody');
        }
        var reasons = (rep.reasons || []).slice(0, 4).map(function (r) {
          return '<li>' + esc(r.what) + '</li>';
        }).join('');
        var moreReasons = (rep.reasons || []).length > 4
          ? '<p class="sub">and ' + (rep.reasons.length - 4) + ' more.</p>' : '';

        /* THE CHANGE ITSELF, as sentences. Harlan does not need solver output;
           he needs to know whether to press the button. */
        var moves = (sum && sum.moves) || [];
        var reassigned = moves.filter(function (m) { return m.kind === 'MOVES'; });

        var diff = placed.map(function (p) {
          return '<li><strong>' + esc(p.customer_name || 'A new customer') + '</strong> \u2192 ' +
            esc(p.driver_name || 'a driver') +
            (p.after ? ' after ' + esc(p.after) : ', next') +
            '<br><span class="sub">' +
              (p.needs_reload
                ? 'Needs a trip back to the barn'
                : 'From the wood already on the truck \u2014 no reload') +
              ' \u00b7 +' + Math.max(0, Number(p.extra_paid_minutes) || 0) + ' paid min' +
            '</span></li>';
        }).join('');

        var movesHtml = reassigned.length
          ? '<li>' + reassigned.slice(0, 3).map(function (m) {
              return esc(m.who || 'A customer') + ' moves from ' + esc(m.from) + ' to ' + esc(m.to);
            }).join('</li><li>') + '</li>'
          : '';

        /* A CUSTOMER WHO CANNOT BE FITTED IS NAMED, WITH WHAT IT WOULD COST. */
        var cannot = refused.map(function (r) {
          return '<li><strong>' + esc(r.customer_name || 'A customer') +
            ' cannot be added today.</strong><br><span class="sub">' + esc(r.why || '') +
            '</span></li>';
        }).join('');

        /* NOTHING MOVED EXCEPT ADDING A STOP — say exactly that, because it is
           the most reassuring thing this card can tell somebody. */
        var nothingElseMoved = placed.length && !reassigned.length
          ? '<p class="sub">Nobody else\u2019s day changes.</p>' : '';

        return '<div class="repaircard">' +
          '<h3>Saturday changed</h3>' +
          (headline.length ? '<p class="sub">' + esc(headline.join(' \u00b7 ')) + '</p>' : '') +
          (reasons ? '<ul class="tight">' + reasons + '</ul>' + moreReasons : '') +
          (diff || movesHtml
            ? '<p class="repair-lead"><strong>Best change ready</strong></p>' +
              '<ul class="tight">' + diff + movesHtml + '</ul>' + nothingElseMoved
            : '') +
          (cannot ? '<ul class="tight">' + cannot + '</ul>' : '') +
          (sum && sum.extra_paid_minutes
            ? '<p class="sub">All promised times still fit. ' +
              '+' + sum.extra_paid_minutes + ' paid minutes in total' +
              (sum.reloads_added ? ', ' + sum.reloads_added + ' extra barn trip' +
                (sum.reloads_added === 1 ? '' : 's') : '') + '.</p>'
            : '') +
          (placed.length || reassigned.length
            ? '<button type="button" class="btn btn--primary btn--sm" data-act="plan-repair">' +
                'REVIEW THE CHANGE' + '</button>'
            : '<button type="button" class="btn btn--quiet btn--sm" data-act="plan-repair">' +
                'LOOK AGAIN' + '</button>') +
          '<p class="sub mb0">Nothing moves until you send it. ' +
            'Deliveries already done stay done.</p>' +
        '</div>';
      }

      var alreadyApproved = d.day_approved === true && !!d.last_commit;
      var isManual = (d.source === 'MANUAL') || state.planSource === 'MANUAL';

      /* Unmistakable, because approving the wrong one sends the wrong day. */
      /* A DAY THAT HAS BEEN SENT IS NOT A RECOMMENDATION (5.0H.51).
       *
       * The plan card's header offers a choice between HSF's draft and the
       * owner's own arrangement, which is the right question before SEND and a
       * confusing one after it — the day is not a proposal any more, and there
       * is nothing to switch to. A screenshot caught a sent Saturday still
       * headed "RECOMMENDED PLAN / this is what gets sent". */
      /* The card's own heading follows the day's state, so the page does not
         say "Recommended plan" over a day that went out an hour ago. */
      {
        var heading = el('planHeading');
        if (heading) {
          heading.textContent = (d.source === 'COMMITTED')
            ? 'The day the drivers have' : 'Recommended plan';
        }
      }

      var sourceBanner = (d.source === 'COMMITTED')
        ? '<div class="planswitch planswitch--sent">' +
            '<div><strong>SENT</strong><br><span class="sub">' +
            'This is the day the drivers have' +
            (d.last_commit && d.last_commit.plan_version
              ? ' — version ' + esc(d.last_commit.plan_version) : '') +
            '. Progress changes the times, not who carries whom.' +
            '</span></div></div>'
        : '<div class="planswitch ' + (isManual ? 'planswitch--manual' : 'planswitch--auto') + '">' +
          '<div><strong>' +
            (isManual ? 'YOUR ARRANGEMENT' : 'HSF\u2019S PLAN') + '</strong><br>' +
            '<span class="sub">' +
              (isManual
                ? 'The stops exactly as you have them on the board below. Approving sends this.'
                : 'Who carries whom, in what order, with the barn trips worked out. ' +
                  'This is what gets sent.') +
            '</span></div>' +
          '<button type="button" class="btn btn--quiet btn--sm" data-act="plan-source" ' +
            'data-id="' + (isManual ? 'OPTIMIZER' : 'MANUAL') + '">' +
            (isManual ? 'SHOW HSF\u2019S DRAFT' : 'SHOW MY ARRANGEMENT') + '</button>' +
        '</div>';

      /* ROAD-AWARE IS THE NORMAL PATH. Everything that used to warn about the
         stop order is now gated on this one boolean, so a healthy Saturday says
         nothing about maps at all. */
      var isDegraded = String(pl.travel_basis || '').toUpperCase() !== 'REAL_ROAD_DATA';

      /* WHAT IS STILL TRUE ON A DAY THAT HAS GONE OUT (5.0H.52, Part 31).
       *
       * The five planning figures are answers to a planning question: how many
       * drivers should this take, will it fit, what will it cost. Once the day
       * is sent those questions are settled — it fits because it went, and the
       * cost estimate was made before anybody turned a wheel. Leaving them up
       * makes a stale estimate look like a live number, and puts "FITS THE DAY:
       * YES" on a screen whose real question is "how far along are we".
       *
       * So a sent day shows what is still true: who is out, how many barn trips
       * they have, and how much of the day is done. The estimates stay
       * reachable and are labelled as what they were. */
      var sentKpis = null;
      if (d.source === 'COMMITTED') {
        var allStops = 0, doneStops = 0;
        (pl.assignments || []).forEach(function (a) {
          (a.stops || []).forEach(function (st) {
            allStops++;
            var v = String(st.status || '').toUpperCase();
            if (v === 'COMPLETE' || v === 'COMPLETED' || v === 'DELIVERED') doneStops++;
          });
        });
        sentKpis =
          '<div class="kpis">' +
            '<div class="kpi"><div class="kpi-label">Drivers out</div><div class="kpi-value">' +
              esc(pl.objective.drivers_used) + '</div></div>' +
            '<div class="kpi ' + (pl.objective.reloads ? 'kpi--warn' : 'kpi--ok') +
              '"><div class="kpi-label">Barn trips</div><div class="kpi-value">' +
              esc(pl.objective.reloads) + '</div></div>' +
            '<div class="kpi ' + (allStops && doneStops === allStops ? 'kpi--ok' : '') +
              '"><div class="kpi-label">Delivered</div><div class="kpi-value">' +
              esc(doneStops) + ' of ' + esc(allStops) + '</div></div>' +
          '</div>' +
          '<p class="sub">' +
            (pl.objective.paid_hours === null || pl.objective.labor_cents === null ||
             pl.objective.labor_cents === undefined
              ? 'This day was planned before it went out.'
              : 'Planned before it went out: about ' + esc(pl.objective.paid_hours) +
                ' paid hours, about $' + (pl.objective.labor_cents / 100).toFixed(2) +
                ' of labour. Those were estimates, not what the day cost.') +
          '</p>';
      }

      /* THE DECISION IN ONE LINE, THEN THE ROUTE (5.0H.55, Part 9).
       *
       * The unsent plan led with five metric cards — drivers, paid hours,
       * reloads, fits-the-day, labour — which is most of a phone screen spent
       * on figures before a person can see the day they are deciding about. The
       * facts are worth having; five separate cards is not how they earn their
       * place above the route.
       *
       * So the same numbers become one sentence, and the route moves up behind
       * it. The cards are still available under the fold for anybody who wants
       * to read them one at a time. */
      var o = pl.objective || {};
      var planLine = d.source === 'COMMITTED' ? '' :
        '<p class="planline">' +
          '<strong>' + esc(o.drivers_used) + ' driver' + (o.drivers_used === 1 ? '' : 's') +
          '</strong>' +
          ' · ' + esc(o.reloads || 0) + ' barn trip' + (o.reloads === 1 ? '' : 's') +
          (o.paid_hours === null || o.paid_hours === undefined
            ? '' : ' · about ' + esc(o.paid_hours) + ' paid hours') +
          (o.labor_cents === null || o.labor_cents === undefined
            ? '' : ' · about $' + (o.labor_cents / 100).toFixed(2) + ' labour') +
          ' · ' + (o.feasible === true
            ? '<span class="ok-i">everyone fits</span>'
            : (o.feasible === false
                ? '<span class="bad-i">does NOT fit</span>'
                : '<span class="warn-i">fit not checked</span>')) +
        '</p>';

      el('planBody').innerHTML = sourceBanner + overCapacityHtml(pl.over_capacity, d, pl) +
        planLine +
        /* WHAT LYLE DECIDED, DIRECTLY UNDER THE DAY'S ONE-LINE SUMMARY
           (5.0H.79F). The first placement was just above the driver cards —
           below the road and capacity warnings — so "what did I override, and
           what does it cost?" took a scroll past things that had nothing to do
           with it. It is the second line of the plan now. */
        routePinsSummaryHtml(pl, d) +
        (sentKpis || ('<details class="det det--figs"><summary>The figures, one at a time</summary>' +
          '<div class="kpis">' +
          '<div class="kpi"><div class="kpi-label">Drivers used</div><div class="kpi-value">' + esc(pl.objective.drivers_used) + '</div></div>' +
          '<div class="kpi"><div class="kpi-label">Paid hours (est.)</div><div class="kpi-value">' + esc(pl.objective.paid_hours === null ? '—' : pl.objective.paid_hours) + '</div></div>' +
          '<div class="kpi ' + (pl.objective.reloads ? 'kpi--warn' : 'kpi--ok') + '"><div class="kpi-label">Reloads</div><div class="kpi-value">' + esc(pl.objective.reloads) + '</div></div>' +
          /* "FITS THE DAY: YES" IS A CLAIM, NOT A LABEL (5.0H.20).

             This rendered YES for anything that was not explicitly false — and
             a manually arranged day reported `feasible: true` without anything
             having been checked. So the planning screen promised a day fitted
             while the approval was about to refuse it. A third state, because
             "we have not worked this out" is the truth for a hand-arranged
             plan. */
          (function () {
            var f = pl.objective.feasible;
            var cls = f === true ? 'kpi--ok' : (f === false ? 'kpi--bad' : 'kpi--warn');
            var val = f === true ? 'YES' : (f === false ? 'NO' : 'NOT CHECKED');
            return '<div class="kpi ' + cls + '"><div class="kpi-label">Fits the day</div>' +
              '<div class="kpi-value">' + val + '</div></div>';
          })() +
          '<div class="kpi"><div class="kpi-label">Labour (est.)</div><div class="kpi-value">' +
            (pl.objective.labor_cents === null || pl.objective.labor_cents === undefined
              ? 'Not worked out'
              : '$' + (pl.objective.labor_cents / 100).toFixed(2)) + '</div></div>' +
        '</div>' +
        '<p class="sub">' + esc(pl.objective.labor_basis || '') + '</p></details>')) +
        /* ONE WARNING, ONCE (5.0H.48).
         *
         * A degraded plan used to say the same thing six times: a badge, a red
         * block, a "what this plan did not know" card, a plain sentence, a
         * yellow banner further down, and a checkbox above the send button.
         * Six restatements of one fact do not make it six times truer — they
         * make the screen look broken, and they bury the two or three things
         * that genuinely differ between one Saturday and the next.
         *
         * On a road-aware day it says nothing at all, because there is nothing
         * to warn about. */
        /* AND NOT ON A DAY THAT HAS ALREADY GONE (5.0H.52, Part 30). "Read it
           before you send it" is advice about a decision that has been made.
           A sent day says what is true of it instead. */
        (isDegraded && d.source !== 'COMMITTED'
          ? '<div class="note-inline"><strong>Road data is unavailable.</strong> ' +
              'This plan uses estimates, so the ORDER of the stops has not been ' +
              'checked against a map. Read it before you send it — you can ' +
              'reorder stops on any route.</div>'
          : '') +
        (isDegraded && d.source === 'COMMITTED'
          ? '<div class="note-inline">This day was planned without road data, so the ' +
              'times are estimates. The stops themselves are exactly what the drivers ' +
              'have.</div>'
          : '') +
        (isDegraded && d.source !== 'COMMITTED' ? missingInputsHtml(d.missing_inputs) : '') +
        /* WHAT THE PLAN IS BASED ON, NOT WHAT BUILT IT (5.0H.22, Part 5/15).

           This read "Engine: hsf-dispatch Revision 3 (vendored solver +
           evaluator) · travel times ESTIMATED". None of that is Harlan's
           business and none of it helps him decide anything. What DOES matter
           is the honest limitation underneath it: the order of stops is worked
           out from workload and truck capacity, not from roads. That claim is
           kept and said in words. */
        (isDegraded || d.source === 'COMMITTED' ? '' :
          '<p class="sub" style="margin-top:8px">Stop order uses real driving times.</p>') +
        (pl.notes || []).filter(function (n) {
          /* The named did-not-fit line below says this once, with the names and
             the advice. The engine's count-only version of the same fact was
             a second amber box on the same screen. */
          if (pl.unassigned && pl.unassigned.length && /did not fit the available driver windows/.test(n)) return false;
          /* On a degraded day the red banner above already says the stop order
             has not been checked against a map; the engine's CAPACITY DRAFT
             note was the same warning in a second box. */
          if (isDegraded && /^CAPACITY DRAFT/.test(n)) return false;
          return true;
        }).map(function (n) { return '<div class="reread">' + esc(n) + '</div>'; }).join('') +
        /* LOAD SEGMENTS, NOT A FLAT LIST (5.0H.12, Gate 2).

           A driver's day is not one list of houses — it is a truckload, a
           drive back to the barn, and another truckload. The reload is the
           expensive part and the part the Operator has to plan around, so it
           is shown as its own labelled band with the capacity it consumes,
           rather than being inferable from a load number on each row. */
        pl.assignments.map(function (a) {
          var segs = a.load_segments || [];
          return '<div class="card" style="margin:12px 0 0;background:#fbfbfc">' +
            '<div class="ordercard-head"><h3>' + esc(a.driver_name) + '</h3>' +
              '<span class="pill">' + esc(a.truck_name || 'truck') + '</span>' +
              (a.capacity_juniors
                ? '<span class="pill">' + esc(a.capacity_juniors) +
                  /* "1.6 Juniors fits" is not English. The pill is a
                     statement about the truck, so it reads as one. */
                  (Number(a.capacity_juniors) === 1 ? ' Junior fits' : ' Juniors fit') +
                  (a.capacity_evidence === 'ESTIMATED' ? ' (estimated)' : '') + '</span>'
                : '') +
              (a.reloads ? '<span class="pill pill--warn">' + a.reloads + ' barn reload' +
                (a.reloads > 1 ? 's' : '') + '</span>' : '') + '</div>' +
            (segs.length
              ? segs.map(function (seg) {
                  /* WHAT IS PHYSICALLY GOING ON THE TRUCK (5.0H.80). Wood first,
                     then the engine's estimate to the hundredth. */
                  return '<div class="loadseg' + (seg.is_reload ? ' loadseg--reload' : '') + '">' +
                    '<div class="loadseg-head">' +
                      '<strong>' + esc(seg.label) + '</strong>' +
                      '<span class="loadseg-from">' + esc(seg.starts_at) + '</span>' +
                      '<span class="loadseg-cap">' + esc(loadPhysicalWords(seg)) + '</span>' +
                    '</div>' +
                    a.stops.filter(function (st) { return st.load_index === seg.segment; })
                      .map(function (st) {
                        return '<div class="stoprow"><span class="seq">' + st.stop_sequence + '</span>' +
                          '<span class="stoprow-main"><b>' + esc(st.customer_name) + '</b>' +
                          /* THE WOOD, SAID ONCE. "1x Custom (220 pieces) · 1
                             Juniors" said the same thing twice, in two
                             vocabularies, and invented a plural. */
                          '<span class="sub">' + esc(st.physical_label || st.package_label) +
                          /* A time HSF does not hold is not printed as "about
                             min". The committed day carries what the driver was
                             sent, and service minutes were never part of it. */
                          (st.service_minutes ? ' · about ' + esc(st.service_minutes) + ' min' : '') +
                          (st.time_commitment
                            ? ' · <strong>' + esc(promiseWords(st.time_commitment)) + '</strong>'
                            : '') +
                          '</span></span>' + pinControlsHtml(st, pl, d) + '</div>';
                      }).join('') +
                    /* THE ENGINE'S NUMBER, UNROUNDED, AND NOTHING TO DECIDE (5.0H.81).

                       The owner's rule: the canonical truck capacity is the
                       planning authority, the optimizer does the load math, and
                       a person is never asked to confirm ordinary arithmetic.
                       Evidence about the truck belongs on the truck's own
                       screen and in the learning review, not here as a chore. */
                    '<p class="sub loadseg-model">Modelled load ' + esc(juniors2(seg.capacity_used)) +
                      ' of ' + esc(juniors2(seg.capacity_juniors)) + ' Juniors' +
                      (seg.at_capacity ? ' (full)'
                        : ' (' + esc(juniors2(seg.capacity_remaining)) + ' spare)') + '.</p>' +
                  '</div>';
                }).join('')
              : a.stops.map(function (st) {
                  return '<div class="stoprow"><span class="seq">' + st.stop_sequence + '</span>' +
                    '<span class="stoprow-main"><b>' + esc(st.customer_name) + '</b>' +
                    '<span class="sub">' + esc(st.package_label) + (st.service_minutes ? ' · ~' + esc(st.service_minutes) + ' min' : '') +
                    (st.time_commitment
                      ? ' · <strong>' + esc(promiseWords(st.time_commitment)) + '</strong>'
                      : '') + '</span></span>' + pinControlsHtml(st, pl, d) + '</div>';
                }).join('')) +
          '</div>';
        }).join('') +
        (pl.unassigned.length
          ? '<div class="reread">' + pl.unassigned.length +
            (pl.unassigned.length === 1 ? ' order' : ' orders') + ' did not fit: ' +
            pl.unassigned.map(function (u) { return esc(u.customer_name); }).join(', ') +
            '. Add availability or move an order to another day.</div>'
          : '') +
        /* ALREADY APPROVED, ACCORDING TO THE SERVER.

           The outcome has to survive the reload that follows a successful
           approval — which is exactly what it did not do at first: `loadPlan()`
           re-rendered the panel and destroyed the status line that had just
           announced success, leaving a fresh enabled button and no evidence
           anything had happened. Worse, tapping it again then produced a second
           route version, because after approving, the world genuinely HAS
           changed and the new plan is a new intent.

           So the approved state is read from `last_commit` on every load. It
           survives a refresh, a PWA reopen, and a second Operator phone,
           because it is a fact on the server rather than a variable in this
           tab. */
        (alreadyApproved
          ? '<p class="statusline okline">Approved — version ' +
              esc(d.last_commit.plan_version) + ', ' + esc(d.last_commit.routes || 0) +
              ' route(s), by ' + esc(d.last_commit.created_by || 'operator') + ' at ' +
              esc(localTime(d.last_commit.created_at)) + '. ' +
              'Drivers get it next time their phone has signal.</p>' +
            repairHtml(d) +
            '<p class="sub">Ordinary progress changes the times, not who carries whom. ' +
              'Changing the day itself is a deliberate act, and the drivers have to ' +
              'accept the new version.</p>'
          : (pl.plan_kind === 'CAPACITY_DRAFT'
              ? '<label class="check-inline"><input type="checkbox" id="orderChecked"> ' +
                  'I have read the stop order and it makes sense</label>'
              : '') +
            '<button type="button" class="btn btn--primary planbtn" data-act="approve-all">' +
              'SEND SATURDAY TO THE DRIVERS' +
            '</button>') +
        /* The in-flight and failure line. Success is rendered above, from the
           server, so it cannot be wiped by the reload that follows it. */
        '<p class="statusline" id="approveState" hidden></p>' +
        '<h3 style="margin-top:18px">Top three drivers for this day</h3>' + topHtml;
    }).catch(function (err) {
      if (state.routeDate !== forDate) return { ok: false, error: err };
      el('planBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      /* RESOLVED, NOT RE-THROWN, AND NOT SILENT (5.0H.81B). A caller that has
         just saved something needs to know the SCREEN failed rather than the
         save; swallowing this made "Saved. The screen could not refresh"
         unreachable. */
      return { ok: false, error: err };
    });
  }

  /* ONE KEY PER APPROVAL INTENT, AND IT SURVIVES A RELOAD.

     Derived from the exact plan being approved — date plus input hash — so the
     same intent always produces the same key. A lost response, a refresh, a PWA
     reopen or a second tap all reconcile against the original commit instead of
     approving the day twice. It is stored as well as derived, so that even if
     the plan were re-fetched mid-flight the in-flight intent keeps its key. */
  function approvalKeyFor(env) {
    if (!env || !env.input_hash) return null;
    return 'approve:' + env.delivery_date + ':' + String(env.input_hash).slice(0, 32);
  }

  function rememberApproval(key, value) {
    try { localStorage.setItem('hsf.op.approval.' + key, JSON.stringify(value)); } catch (e) {}
  }
  function approveAll() {
    var env = state.planEnvelope;
    if (!env || !env.plan || !env.plan.assignments || !env.plan.assignments.length) {
      toast('No plan to approve — open ROUTES again.');
      return;
    }
    if (!env.plan_id || !env.input_hash || !env.server_plan_token || !env.plan_fingerprint) {
      toast('This plan is missing its identity. Refresh ROUTES and try again.');
      return;
    }

    var key = approvalKeyFor(env);
    var btn = document.querySelector('[data-act="approve-all"]');
    var statusLine = el('approveState');

    /* Duplicate taps are prevented while the request is in flight AND after it
       has durably completed — the button is not re-enabled on success. */
    if (state.approving) return;
    state.approving = true;
    if (btn) { btn.disabled = true; btn.textContent = 'APPROVING…'; }
    if (statusLine) { statusLine.hidden = false; statusLine.textContent = 'Sending the whole day…'; }

    var body = {
      date: state.routeDate, action: 'APPROVE_ALL',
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
    rememberApproval(key, { at: new Date().toISOString(), date: state.routeDate, status: 'SENDING' });

    api('/operator/plan', { method: 'POST', body: body }).then(function (r) {
      rememberApproval(key, { at: new Date().toISOString(), date: state.routeDate,
        status: 'COMMITTED', plan_version: r.plan_version, commit: r.plan_commit_id });
      state.approving = false;
      if (btn) btn.textContent = r.replayed ? 'ALREADY APPROVED' : 'APPROVED';
      if (statusLine) {
        statusLine.hidden = false;
        statusLine.className = 'okline';
        statusLine.textContent = (r.replayed ? 'Already approved — ' : 'Approved — ') +
          'version ' + r.plan_version + ', ' + r.routes.length + ' route(s) frozen. ' +
          (r.removed_stops ? r.removed_stops + ' stop(s) removed. ' : '') +
          'Drivers get it next time their phone has signal.';
      }
      loadPlan(); loadBoard();
    }).catch(function (err) {
      state.approving = false;

      /* THE RESPONSE MAY HAVE BEEN LOST AFTER THE SERVER COMMITTED.

         Re-enabling the button here could approve the day a second time. So the
         durable server state is asked first, using the same key — which is
         exactly what the idempotency key is for. */
      api('/operator/plan?date=' + encodeURIComponent(state.routeDate)).then(function (fresh) {
        var committed = fresh && fresh.last_commit &&
          fresh.last_commit.idempotency_key === key && fresh.last_commit.status === 'COMMITTED';
        if (committed) {
          if (btn) btn.textContent = 'APPROVED';
          if (statusLine) {
            statusLine.hidden = false;
            statusLine.className = 'okline';
            statusLine.textContent = 'Approved — the connection dropped before the answer ' +
              'arrived, but the day did go through (version ' + fresh.last_commit.plan_version + ').';
          }
          loadBoard();
          return;
        }
        if (btn) { btn.disabled = false; btn.textContent = 'APPROVE &\u00a0SEND'; }
        if (statusLine) {
          statusLine.hidden = false;
          statusLine.className = 'errline';
          statusLine.textContent = 'NOT approved: ' + err.message;
        }
        loadPlan();
      }).catch(function () {
        if (btn) { btn.disabled = false; btn.textContent = 'APPROVE &\u00a0SEND'; }
        if (statusLine) {
          statusLine.hidden = false;
          statusLine.className = 'errline';
          statusLine.textContent = 'Could not reach HSF. Nothing was approved.';
        }
      });
    });
  }

  function loadDayBefore() {
    /* THIS ONE HAD NO GUARD AT ALL (found 5.0H.56 continuation, Item 1).
       Every other day loader remembers the date it asked about and drops a
       response that arrives after the day has moved on. This one painted
       whatever came back, so changing the date twice quickly left last
       selection's day-before texts under the new day's heading. */
    var forDate = state.routeDate;
    api('/operator/comms?date=' + encodeURIComponent(forDate)).then(function (d) {
      if (state.routeDate !== forDate) return;
      stampDate('#dbCard', forDate);
      el('dbBody').innerHTML = d.needs_day_before.length
        ? '<p class="sub">Every scheduled delivery gets a day-before update. ' + d.count + ' still needs one.</p>' +
          d.needs_day_before.map(function (r) {
            return '<div class="ordercard">' +
              '<div class="ordercard-head"><strong>' + esc(r.customer_name) + '</strong>' +
                '<span class="pill">' + esc(r.phone || 'no phone') + '</span>' +
                '<span class="pill">stop ' + esc(r.stop_sequence) + '</span></div>' +
              '<textarea class="msgbox" id="db_' + esc(r.order_id) + '">' + esc(r.suggested_text) + '</textarea>' +
              '<div class="reread">READ IT, SEND IT FROM YOUR PHONE, THEN RECORD IT.</div>' +
              btnHtml('I SENT IT', 'daybefore', r.order_id, 'btn--ok btn--sm') +
            '</div>';
          }).join('')
        : '<p class="empty">Nothing waiting for ' + esc(d.delivery_date) + '. Either no approved stops, or every customer already got theirs.</p>';
    }).catch(function (err) {
      if (state.routeDate !== forDate) return;
      el('dbBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>';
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
        paintAssignmentBoard(board);
        paintSaturday(board);
        paintByDriver();
        /* The decision block at the top of the day screen (5.0H.55, Part 6). */
        paintWhoDrives(board);
        /* WHICH DAY THESE FOUR CARDS ARE NOW SHOWING. `forDate`, not
           `state.routeDate`: they describe the day that was asked for. */
        stampDate('.card--decide', forDate);
        stampDate('#saturdayCard', forDate);
        stampDate('#assignCard', forDate);
        stampDate('#byDriverCard', forDate);
        return board;
      })
      .catch(function (err) {
        if (gen !== boardGen) return null;
        var host = el('unassignedBody') || el('routesBody');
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
                  '<p class="sub">' + esc(r.summary) + '</p>' +
                  (r.ready ? ''
                    : '<details><summary>What is missing</summary>' +
                      (r.missing || []).map(function (m) {
                        return '<div class="stoprow"><span class="stoprow-main"><b>' +
                          esc(m.label) + '</b><span class="sub">' + esc(m.why || '') +
                          '</span></span></div>';
                      }).join('') +
                      (r.problems || []).map(function (pb) {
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

  function paintAssignmentBoard(board) {
    var host = el('unassignedBody');
    if (!host) return;
    var t = board.totals;

    var counts = '<div class="kpis">' +
      '<div class="kpi"><div class="kpi-label">On this day</div><div class="kpi-value">' +
        esc(t.orders_on_this_date) + '</div></div>' +
      '<div class="kpi ' + (t.unassigned ? 'kpi--warn' : 'kpi--ok') + '">' +
        '<div class="kpi-label">Unassigned</div><div class="kpi-value">' +
        esc(t.unassigned) + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">In a draft</div><div class="kpi-value">' +
        esc(t.draft) + '</div></div>' +
      '<div class="kpi"><div class="kpi-label">Total load</div><div class="kpi-value">' +
        esc(t.day_junior_equivalents) + ' Juniors</div></div>' +
    '</div>';

    var assignable = (board.orders || []).filter(function (o) {
      return o.state === 'UNASSIGNED' || o.state === 'DRAFT';
    });

    var cards = assignable.length
      ? assignable.map(function (o) {
          return '<div class="card ordercard" data-order="' + esc(o.order_id) + '">' +
            '<div class="ordercard-head"><h3>' + esc(o.customer_name) + '</h3>' +
              (o.state === 'UNASSIGNED'
                ? '<span class="pill pill--warn">UNASSIGNED</span>'
                : '<span class="pill pill--ok">' + esc(o.assigned_driver_name || 'DRAFT') + '</span>') +
            '</div>' +
            '<p class="sub"><strong>' + esc(o.items_summary) + '</strong> · ' +
              esc(o.service || '') + ' · ' + esc(o.junior_equivalents) + ' Juniors</p>' +
            (o.area ? '<p class="sub">' + esc(o.area) + '</p>' : '') +
            (o.time_commitment
              ? '<p class="sub"><strong>Committed: ' + esc(o.time_commitment) + '</strong></p>'
              : '') +
            (o.preferred_driver_name
              ? '<p class="sub">Prefers ' + esc(o.preferred_driver_name) + '</p>' : '') +
            (o.blocker
              ? '<p class="sub blocker-line"><strong>' + esc(o.blocker.what) + '</strong> — ' +
                esc(o.blocker.action) + '</p>'
              : '') +
            '<button type="button" class="btn btn--primary btn--big" ' +
              'data-act="assign-driver" data-id="' + esc(o.order_id) + '">' +
              (o.state === 'UNASSIGNED' ? 'ASSIGN DRIVER' : 'MOVE TO ANOTHER DRIVER') +
            '</button>' +
          '</div>';
        }).join('')
      : '<p class="empty">Nothing to assign for ' + esc(board.delivery_date) + '.</p>';

    var needsDate = (board.date_needed || []).length
      ? '<div class="card card--warn"><h3>Needs a date</h3>' +
        '<p class="sub">These are real orders with no date yet. They are deliberately ' +
          'not shown on this Saturday.</p>' +
        board.date_needed.map(function (o) {
          return '<div class="stoprow"><span class="stoprow-main"><b>' +
            esc(o.customer_name) + '</b><span class="sub">' + esc(o.action) + '</span></span></div>';
        }).join('') + '</div>'
      : '';

    var rdyHost = el('readinessBody');
    if (!rdyHost) {
      /* Placed above the order cards: who can actually leave is the first
         thing that matters on a Saturday morning. */
      host.insertAdjacentHTML('beforebegin',
        '<h2 class="h">Drivers</h2><div id="readinessBody"><p class="empty">Loading…</p></div>');
    }
    loadDriverReadiness(board.delivery_date);

    host.innerHTML = counts +
      (state.lastUndo
        ? '<button type="button" class="btn btn--quiet btn--sm" data-act="assign-undo">' +
          'UNDO ' + esc(state.lastUndo.label) + '</button>'
        : '') +
      cards + needsDate;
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

  function openDriverSheet(orderId) {
    var board = state.board;
    if (!board) return;
    var order = (board.orders || []).find(function (o) { return o.order_id === orderId; });
    if (!order) return toast('That order is no longer on this day — reload');

    openSheet({
      title: 'Who takes ' + order.customer_name + '?',
      subtitle: order.items_summary + ' · ' + order.junior_equivalents + ' Juniors of wood' +
        (order.time_commitment ? ' · promised ' + order.time_commitment : ''),
      okLabel: null,
      body: '<p class="empty">Working out who fits…</p>'
    });

    /* The sheet this answer belongs to. A slow response for one customer must
       never repaint the sheet for a different one. */
    state.sheetFor = orderId;
    var forDate = state.routeDate;
    api('/operator/assignment-options?date=' + encodeURIComponent(forDate) +
        '&order_id=' + encodeURIComponent(orderId))
      .then(function (opt) {
        if (state.sheetFor !== orderId || state.routeDate !== forDate) return;
        paintDriverSheet(orderId, order, opt);
      })
      .catch(function (err) {
        if (state.sheetFor !== orderId) return;
        var b = el('sheetBody');
        if (b) b.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
      });
  }

  function paintDriverSheet(orderId, order, opt) {
    var host = el('sheetBody');
    if (!host) return;

    var row = function (d, cls) {
      return '<button type="button" class="btn ' + (cls || 'btn--ghost') + ' driverpick" ' +
          'data-act="assign-pick" data-id="' + esc(orderId) + '" ' +
          'data-driver="' + esc(d.driver_id) + '">' +
        '<span class="driverpick-name">' + esc(d.driver_name) +
          (d.already_assigned ? ' <span class="pill pill--ok">CURRENT</span>' : '') +
          (d.preferred ? ' <span class="pill">ASKED FOR</span>' : '') + '</span>' +
        '<span class="driverpick-line">' +
          esc(d.availability === 'YES' ? 'CAN DRIVE'
            : d.availability === 'NO' ? 'CAN\u2019T' : 'NOT ASKED') +
          ' · ' + esc(d.assigned_stops) + ' stop' + (d.assigned_stops === 1 ? '' : 's') +
          ' assigned' +
        '</span>' +
        '<span class="driverpick-why"><strong>' + esc(d.fit) + '</strong></span>' +
        (d.detail && d.detail.length
          ? '<span class="driverpick-line">' + esc(d.detail.join(' · ')) + '</span>'
          : '') +
      '</button>';
    };

    /* A blocked driver is not a choice — it is a repair, and it is drawn as one. */
    var blockedRow = function (d) {
      var first = (d.blockers && d.blockers[0]) || {};
      return '<div class="reread">' +
        '<strong>' + esc(d.driver_name) + '</strong> — ' + esc(d.fit) +
        (first.action
          ? ' <button type="button" class="btn btn--quiet btn--sm" ' +
            'data-act="fix-driver" data-driver="' + esc(d.driver_id) + '">' +
            esc(first.action) + '</button>'
          : '') +
      '</div>';
    };

    var recommended = opt.recommended || [];
    var other = opt.other_available || [];
    var blocked = opt.blocked || [];

    host.innerHTML =
      (recommended.length
        ? '<h3>RECOMMENDED</h3>' + recommended.map(function (d) {
            return row(d, 'btn--ghost driverpick--best'); }).join('')
        : '') +
      (other.length
        ? '<h3>OTHER AVAILABLE</h3>' + other.map(function (d) { return row(d); }).join('')
        : '') +
      (opt.nothing_fits
        ? '<div class="reread"><strong>' + esc(opt.nothing_fits.what) + '</strong>' +
          '<br><span class="sub">' + esc(opt.nothing_fits.why) + '</span>' +
          '<br><strong>Fix:</strong> ' + esc(opt.nothing_fits.fix) + '</div>'
        : '') +
      (order.assigned_driver_id
        ? '<button type="button" class="btn btn--quiet" data-act="assign-pick" ' +
          'data-id="' + esc(orderId) + '" data-driver="">TAKE OFF THE DAY</button>'
        : '') +
      (blocked.length
        ? '<details class="blockeddrivers"><summary>WHY NOT THE OTHERS (' +
            blocked.length + ')</summary>' +
          '<p class="sub">Each of these has one thing wrong with it. Fixing it ' +
            'usually takes a minute.</p>' +
          blocked.map(blockedRow).join('') + '</details>'
        : '');
  }

  /* ---------------------------------------------------------------------------
     ONE TAP FILLS THE DAY (5.0H.19, Part 4)

     A draft, never an approval. The confirmation dialog exists because this
     rearranges a Saturday and Harlan should know it is about to; it is the only
     dialog in the whole assignment flow, and it is not on the two-tap path.
     --------------------------------------------------------------------------- */
  function suggestAssignments() {
    /* ONE TAP, NOT TWO.

       The first version opened a confirmation. That makes SUGGEST ASSIGNMENTS
       a two-tap action, which is exactly what this pass set out to remove — and
       the confirmation was protecting nothing, because a suggestion writes a
       DRAFT, sends nothing, and is undone by assigning anything differently.
       Confirmations belong on APPROVE & SEND, where something leaves the
       building. */
    var date = state.routeDate;
    /* What is happening, in words Harlan would use. Not "building matrix". */
    toast('Planning the roads\u2026');
    /* ONE KEY PER INTENT, NOT PER TAP (5.0H.81B).

       This was `Date.now()`, so three taps on a morning with no signal were
       three different operations and the server was right to perform all
       three. The intent is "fill this day's draft from the facts as they stand
       now", and the facts are identified by the plan's input hash when the
       screen has one. Tap it twice with nothing changed and the second is
       recognised as the same request; change the day and it is a new one. */
    var facts = (state.planEnvelope && state.planEnvelope.input_hash) || 'boot';
    var intent = 'sug_' + date + '_' + String(facts).slice(0, 24);
    return mutate('/operator/suggest-assignments', { date: date },
      { intent: intent, keyField: 'write_key', sameKeyRetry: true }
    ).then(function (out) {
      if (out.state === 'REJECTED' || out.state === 'RETRY' || out.state === 'UNKNOWN') {
        toast(mutationWords(out, 'The plan'));
        return null;
      }
      var res = out.data || {};
      if (out.recovered) toast('Plan saved. The reply was lost, so HSF checked.');
      return res;
    }).then(function (res) {
      if (!res) return null;
      return finishSuggestion(res);
    });
  }

  /* The part that runs once the draft is on the server: paint what it did, then
     refresh the screen. A refresh that fails from here says so — it is not the
     suggestion failing (5.0H.81B). */
  function finishSuggestion(res) {
    return Promise.resolve(res).then(function (res) {
      toast(res.already_suggested
        ? 'That plan was already saved. Nothing was placed twice.'
        : (res.headline || 'Draft filled'));
      state.lastSuggestion = res;
      /* The plan envelope holds a token taken BEFORE this mutation; leaving it
         stale means APPROVE & SEND is refused until the Operator refreshes by
         hand, which reads as the app being broken. */
      /* THE SUGGESTION IS SAVED BEFORE THIS LINE. Whatever fails from here on
         is the SCREEN failing to refresh, and it must say so: the owner pressed
         this three times on a Saturday morning because a refresh error read as
         the suggestion having failed. */
      return loadBoard().then(function (board) {
        paintSuggestionResult(res);
        return loadPlan().then(function (plan) {
          return { board: board, plan: plan };
        });
      }).then(function (got) {
        return loadMap().then(function () { return got; }, function () { return got; });
      }).then(function (got) {
        var boardFailed = got && got.board && got.board.ok === false;
        var planFailed = got && got.plan && got.plan.ok === false;
        if (boardFailed || planFailed) {
          toast('Plan saved. The screen could not refresh it. Reopen the day to see it.');
        }
        return res;
      }, function () {
        toast('Plan saved. The screen could not refresh it. Reopen the day to see it.');
        return res;
      });
    });
  }

  /* What the suggestion could NOT do, with the money and the repair — shown
     under the Saturday card rather than as a toast that disappears. */
  function paintSuggestionResult(res) {
    var host = el('saturdayBody');
    if (!host || !res) return;
    if (!res.unplaced || !res.unplaced.length) return;
    var box = document.createElement('div');
    box.innerHTML =
      '<h3>' + esc(res.headline) + '</h3>' +
      res.unplaced.map(function (u) {
        return '<div class="reread">' +
          '<strong>' + esc(u.amount_due_display) + ' — ' + esc(u.customer_name) + '</strong>' +
          '<br><span class="sub">' + esc(u.why) + '</span>' +
          '<br><strong>Fix:</strong> ' + esc(u.fix) +
        '</div>';
      }).join('');
    host.appendChild(box);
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

  function pinControlsHtml(st, pl, d) {
    var sent = d && d.source === 'COMMITTED';
    if (pinnedOrderIds(pl).indexOf(st.order_id) !== -1) {
      return ' <span class="pill pill--brand">PINNED FIRST</span>' +
        (sent ? '' : ' <button type="button" class="btn btn--quiet btn--xs" data-act="pin-unpin" ' +
          'data-id="' + esc(st.order_id) + '">UNPIN</button>');
    }
    /* Nothing to offer on a day already sent, or on a stop that is already
       first — a MAKE FIRST that changes nothing is a button that lies. */
    if (sent || Number(st.stop_sequence) === 1) return '';
    return ' <button type="button" class="btn btn--quiet btn--xs" data-act="pin-first" ' +
      'data-id="' + esc(st.order_id) + '">MAKE FIRST</button>';
  }

  /* WHAT HSF SUGGESTED, WHAT LYLE DECIDED, AND WHAT THE DIFFERENCE COSTS. Said
     in driver minutes and dollars, never as a score, and never as guilt: Lyle
     may reasonably spend minutes getting a let-down customer their wood first.
     HSF's job is to state the price, not to argue him out of it. */
  function routePinsSummaryHtml(pl, d) {
    var rp = pl && pl.route_pins;
    if (!rp) return '';
    var sent = d && d.source === 'COMMITTED';
    var applied = rp.applied || [];
    var out = '';
    /* A REFUSAL IS A WARNING, NOT AN ERROR — amber, like the other things on
       this screen a person should read before approving. */
    if (rp.refused) {
      out += '<div class="reread"><strong>' + esc(rp.refused.says) +
        '</strong> HSF is showing its suggested order instead.</div>';
    }
    /* LYLE'S DECISION, STATED PLAINLY. The first version drew this in the
       brand-red box the screen uses for "road data is unavailable", which made
       an owner's deliberate choice look like something had gone wrong — the
       opposite of the intent, and a quiet nudge back toward the shortest route.
       It is a second summary line now, in the same voice as the one above it. */
    if (applied.length) {
      out += '<p class="planline"><strong>Your route:</strong> ' +
        (applied.length === 1 ? 'one delivery pinned first'
                              : applied.length + ' deliveries pinned first') +
        ', the rest optimised around ' + (applied.length === 1 ? 'it' : 'them') + '.' +
        (rp.cost && rp.cost.says ? ' Versus HSF\u2019s suggestion: ' + esc(rp.cost.says) : '') +
        '</p>';
    }
    if ((rp.pins || []).length && !sent) {
      out += '<button type="button" class="btn btn--quiet btn--sm" data-act="pin-reset">' +
        'RESET TO HSF\u2019S SUGGESTED ORDER</button>';
    }
    return out;
  }

  function setRoutePin(orderId, action) {
    var body = { date: state.routeDate, action: action };
    if (orderId) body.order_id = orderId;
    /* A pin made from this screen is the owner's own decision. The narrower
       CUSTOMER_PRIORITY reason is kept for when that is what it was. */
    if (action === 'FIRST') body.reason = 'OWNER_DECISION';
    /* END-STATE AGAIN (5.0H.81B): the pin is either there or it is not, so a
       lost reply is settled by reading the pins back. A REFUSED pin is still
       news — the server's sentence is what Lyle needs to see. */
    return mutate('/operator/route-pins', body, {
      verify: function () {
        return api('/operator/route-pins?date=' + encodeURIComponent(state.routeDate))
          .then(function (r) {
            var pins = (r && r.pins) || [];
            if (action === 'RESET') return pins.length === 0;
            var has = pins.some(function (p) { return p.order_id === orderId; });
            return action === 'UNPIN' ? !has : has;
          });
      }
    }).then(function (out) {
      toast(out.state === 'COMMITTED'
        ? ((out.data && out.data.says) ||
           (action === 'RESET' ? 'Back to HSF\u2019s suggested order'
                               : (action === 'UNPIN' ? 'Unpinned' : 'Pinned first')))
        : mutationWords(out, 'That change'));
      loadPlan();
    });
  }

  /* ---------------------------------------------------------------------------
     EARLIER AND LATER (5.0H.19, Part 7)

     One tap, one swap, and an UNDO that is simply the opposite tap — which the
     server names in its own response so the screen never has to work it out.
     --------------------------------------------------------------------------- */
  function moveStop(stopId, direction) {
    /* THE VERSION THIS SCREEN WAS DRAWN FROM.

       `expected_version` was optional and the UI never sent it, so the
       stale-write protection existed in the endpoint and was never exercised by
       the only thing that calls it. A second Operator could reorder the same
       route and neither would be told. */
    var order = (state.board && (state.board.orders || []).find(function (o) {
      return o.stop_id === stopId; })) || null;
    var driver = order && (state.board.drivers || []).find(function (d) {
      return d.driver_id === order.assigned_driver_id; });
    return api('/operator/reorder', { method: 'POST', body: {
      stop_id: stopId, direction: direction,
      expected_version: order && order.route_version !== undefined
        ? order.route_version : undefined
    } }).then(function (res) {
      if (!res.moved) { toast(res.note); return null; }
      state.lastStopUndo = res.undo;
      toast(res.note);
      return loadBoard();
    }).catch(function (err) { toast(err.message); return loadBoard(); });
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
      title: 'Who is driving on ' + board.delivery_date + '?',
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
      if (a === 'NO') return '<span class="pill pill--bad">CAN\u2019T</span>';
      return '<span class="pill">NOT ASKED</span>';
    };
    var btn = function (d, response, label, cls) {
      var on = d.availability === response ||
        (response === 'PENDING' && d.availability !== 'YES' && d.availability !== 'NO');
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
    var inPlay = rows.filter(function (d) {
      return d.availability === 'YES' || d.availability === 'NO' || d.assigned_stops > 0;
    });
    var rest = rows.filter(function (d) { return inPlay.indexOf(d) === -1; });

    var oneRow = function (d) {
      return '<div class="rowcard">' +
        '<div class="rowcard-main"><strong>' + esc(d.driver_name) + '</strong> ' +
          pill(d.availability) +
          '<div class="sub">' +
            esc(d.capacity_juniors
              ? d.capacity_juniors + ' Juniors measured'
              : 'Truck not measured') +
          '</div>' +
        '</div>' +
        '<div class="rowcard-actions">' +
          btn(d, 'YES', 'CAN DRIVE', 'btn--ok') +
          btn(d, 'NO', 'CAN\u2019T', 'btn--danger') +
          btn(d, 'PENDING', 'NOT ASKED', 'btn--dark') +
        '</div>' +
      '</div>';
    };

    return '<p class="sub">This changes THIS day only. Next Saturday is a ' +
        'separate question.</p>' +
      '<div class="rowcard-actions">' +
        '<button type="button" class="btn btn--dark btn--sm" data-act="ask-drivers">' +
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

  /* WHO CAN DRIVE, AS THE FIRST THING ON THE SCREEN (5.0H.55, Part 6).
   *
   * The preferred drivers first, because those are the ones Harlan asks first
   * anyway, and everybody else behind a fold. Two taps per person, and the row
   * says what it already knows — a driver who has answered is shown answered,
   * not asked again.
   *
   * This does NOT replace the availability sheet, which does the asking, the
   * group message and the wider roster. It puts the decision itself where the
   * decision belongs. */
  function whoDrivesHtml(board) {
    var drivers = (board && board.drivers) || [];
    if (!drivers.length) {
      return '<p class="empty">No drivers on the roster yet. ' +
        '<button type="button" class="linkbtn linkbtn--tap" data-act="more-open" ' +
        'data-id="drivers">Add drivers</button></p>';
    }
    /* Preferred first, then anybody who has already answered, then the rest. */
    /* WHO IS WORTH ASKING, IN ORDER. A driver who has already answered is
       shown as answered rather than asked again; somebody who cannot be planned
       at all — no truck on file, not trained — is behind the fold, because
       putting them in front of the decision is how a roster of two hundred
       buries the four people who actually drive. */
    var rank = function (d) {
      if (d.availability === 'YES') return 0;
      if (d.eligible && d.availability === 'NOT_ASKED') return 1;
      if (d.availability === 'NO') return 2;
      return 3;
    };
    var sorted = drivers.slice().sort(function (a, b) {
      var r = rank(a) - rank(b);
      return r !== 0 ? r : String(a.driver_name || '').localeCompare(String(b.driver_name || ''));
    });
    var head = sorted.filter(function (d, i) { return i < 8; });
    var rest = sorted.slice(8);

    /* WHICH TRUCK, ASKED ONLY OF THE DRIVER WHO HAS A CHOICE
       (5.0H.56 continuation, Item 2).

       Almost every driver has one truck. They see nothing here and their
       Saturday is exactly as many taps as it was. Lowell has his Frontier and
       his father's Silverado, so after he says YES there is one more question
       with one tap in it, and it appears in the same row he was just tapping
       rather than on some fleet screen.

       It is only drawn after YES because the question is meaningless otherwise:
       nobody needs to know which truck a driver who is not coming would have
       brought. And it is never answered automatically — driving somebody
       else's truck is a permission a person gives. */
    var truckPick = function (d) {
      if (!d.truck_choices || d.availability !== 'YES') return '';
      var chosen = null;
      for (var i = 0; i < d.truck_choices.length; i++) {
        if (d.truck_choices[i].chosen) chosen = d.truck_choices[i];
      }
      return '<div class="trkpick' + (chosen ? ' trkpick--done' : '') + '">' +
        '<span class="trkpick-q">' + (chosen ? 'Bringing' : 'Which truck?') + '</span>' +
        d.truck_choices.map(function (t) {
          return '<button type="button" class="btn btn--sm ' +
            (t.chosen ? 'btn--ok' : 'btn--quiet') + '" data-act="truck-pick" ' +
            'data-driver="' + esc(d.driver_id) + '" data-truck="' + esc(t.id) + '"' +
            (t.chosen ? ' aria-pressed="true"' : '') + '>' +
            esc(t.described_as) + '</button>';
        }).join('') + '</div>';
    };

    var row = function (d) {
      var yes = d.availability === 'YES', no = d.availability === 'NO';
      return '<div class="drow">' +
        '<span class="drow-n">' + esc(d.driver_name || 'Driver') +
          (d.eligible ? '' : '<span class="drow-tag">' +
            esc((d.blockers && d.blockers[0] && (d.blockers[0].action || d.blockers[0].what)) ||
                'not ready') + '</span>') + '</span>' +
        '<span class="drow-b">' +
          '<button type="button" class="btn btn--sm ' + (yes ? 'btn--ok' : 'btn--quiet') + '" ' +
            'data-act="avail-set" data-driver="' + esc(d.driver_id) + '" data-response="YES"' +
            (yes ? ' aria-pressed="true"' : '') + '>YES</button>' +
          '<button type="button" class="btn btn--sm ' + (no ? 'btn--danger' : 'btn--quiet') + '" ' +
            'data-act="avail-set" data-driver="' + esc(d.driver_id) + '" data-response="NO"' +
            (no ? ' aria-pressed="true"' : '') + '>NO</button>' +
        '</span>' + truckPick(d) + '</div>';
    };

    var yesCount = drivers.filter(function (d) { return d.availability === 'YES'; }).length;
    var needTruck = drivers.filter(function (d) {
      return d.availability === 'YES' && d.needs_truck_choice;
    }).length;
    return head.map(row).join('') +
      (rest.length
        ? '<details class="det"><summary>' + rest.length + ' more on the roster</summary>' +
          rest.map(row).join('') + '</details>'
        : '') +
      '<p class="sub decide-n">' +
        (yesCount === 0
          ? 'Nobody has said yes yet. A Saturday needs at least one.'
          : needTruck === 0
            ? yesCount + ' driver' + (yesCount === 1 ? '' : 's') + ' can drive. ' +
              'Plan the day when you are happy with that.'
            /* THE DAY CANNOT BE PLANNED AROUND A DRIVER WHOSE TRUCK NOBODY HAS
               NAMED, and saying "3 drivers can drive" while one of them has no
               capacity is the same class of contradiction as a stale heading. */
            : yesCount + ' driver' + (yesCount === 1 ? '' : 's') + ' can drive, but ' +
              (needTruck === 1 ? 'one still needs a truck picked' :
               needTruck + ' still need a truck picked') + '. ' +
              'Until then they get no customers.') + '</p>';
  }

  function paintWhoDrives(board) {
    var host = el('whoDrives');
    if (host) host.innerHTML = whoDrivesHtml(board);
    /* And the question itself, so it always names the day being decided. */
    var h = el('decideH');
    if (h) h.textContent = 'Who can drive ' + satDateWords(state.routeDate) + '?';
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
    return api('/operator/availability', { method: 'POST', body: {
      date: state.routeDate, driver_id: driverId, response: response
    } }).then(function () {
      return loadBoard().then(function (board) {
        /* Repaint the open sheet in place so the taps feel instant and the
           list does not jump back to the top. */
        var host = el('sheetBody');
        if (host && board) host.innerHTML = availabilityHtml(board);
        /* And the decision block on the screen behind it, which is now the
           first thing on the page. */
        if (board) paintWhoDrives(board);
        /* The availability TOOL screen, when that is what is open. Repainting
           whichever surface exists is why there is one of these functions
           rather than two. */
        if (el('availBody')) loadAvailability();
      });
    }).catch(function (err) { toast(err.message); });
  }

  /* ASK DRIVERS — a message Harlan sends himself.

     Deliberately NOT an SMS integration. This app has no messaging
     infrastructure and pretending otherwise would mean a driver never got asked
     while a screen said they had been. It writes the words and copies them; the
     sending is a human tapping send in their own Messages app, which is exactly
     how it works today. */
  function openAskDriversSheet() {
    var board = state.board;
    if (!board) return;
    var day = board.day || {};
    var unknown = (board.drivers || []).filter(function (d) {
      return d.availability !== 'YES' && d.availability !== 'NO'; });
    var text = 'HSF ' + board.delivery_date + ' — can you drive this Saturday? ' +
      (day.orders ? day.orders + ' deliveries on the books. ' : '') +
      'Reply YES or NO and I will put you down.';

    openSheet({
      title: 'Ask about ' + board.delivery_date,
      subtitle: unknown.length + ' driver(s) have not answered',
      okLabel: null,
      body:
        '<textarea class="msgbox" id="askText" rows="4">' + esc(text) + '</textarea>' +
        '<div class="reread"><strong>Nothing is sent from here.</strong> This app ' +
          'does not send messages. Copy the words, send them from your own phone, ' +
          'then tap each answer in on the availability list.</div>' +
        '<button type="button" class="btn btn--primary" data-act="copy-ask">COPY THE MESSAGE</button>' +
        (unknown.length
          ? '<h3>Still to answer</h3><p class="sub">' +
            esc(unknown.slice(0, 20).map(function (d) { return d.driver_name; }).join(', ')) +
            (unknown.length > 20 ? ' and ' + (unknown.length - 20) + ' more' : '') + '</p>'
          : '<p class="sub">Everybody has answered.</p>')
    });
  }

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

  /* ---------------------------------------------------------------------------
     REPAIR THE DAY WHEN SOMEBODY DROPS OUT (5.0H.20, Parts 11, 12)

     A suggestion, shown before anything is written, phrased as the few moves it
     actually makes rather than as a new plan. Everybody still driving keeps
     their customers and their order — Harlan should be able to read the repair in
     five seconds and recognise his own day in it.
     --------------------------------------------------------------------------- */
  function suggestReassignment() {
    return api('/operator/suggest-reassignment?date=' + encodeURIComponent(state.routeDate))
      .then(function (r) {
        state.repair = r;
        if (!r.needs_repair) { toast(r.headline || 'Nothing needs reassigning'); return; }
        var p = r.proposal || {};
        openSheet({
          title: 'Repair this day?',
          subtitle: r.headline,
          okLabel: null,
          body:
            '<div class="note-inline"><strong>' + esc(p.summary || '') + '</strong></div>' +
            (p.moves && p.moves.length
              ? '<h3>What moves</h3>' + p.moves.map(function (m) {
                  return '<div class="rowcard"><div class="rowcard-main">' +
                    '<strong>' + esc(m.customer_name) + '</strong> — ' +
                    esc(m.from_driver_name) + ' → ' + esc(m.to_driver_name) +
                    (m.adds_reload ? ' <span class="pill pill--warn">ADDS A RELOAD</span>' : '') +
                    (m.capacity_unverified
                      ? ' <span class="pill pill--warn">CAPACITY NOT VERIFIED</span>' : '') +
                  '</div></div>';
                }).join('')
              : '') +
            (p.unchanged_drivers && p.unchanged_drivers.length
              ? '<p class="sub">Unchanged: ' + esc(p.unchanged_drivers.join(', ')) + '</p>'
              : '') +
            (p.unplaced && p.unplaced.length
              ? '<h3>Still nobody</h3>' + p.unplaced.map(function (u) {
                  return '<div class="reread"><strong>' + esc(u.amount_due_display) +
                    ' — ' + esc(u.customer_name) + '</strong><br>' +
                    '<span class="sub">' + esc(u.why) + '</span><br>' +
                    '<strong>Fix:</strong> ' + esc(u.fix) + '</div>';
                }).join('')
              : '') +
            ((r.approved_and_affected || []).length
              ? '<div class="reread"><strong>Some of this is on an approved day.</strong> ' +
                'Changing it goes through the whole-day replan.</div>'
              : '') +
            (p.moves && p.moves.length
              ? '<button type="button" class="btn btn--primary btn--big" ' +
                'data-act="apply-reassignment">APPLY REPAIR</button>' +
                '<p class="sub">This writes a DRAFT. Nothing is approved and nobody ' +
                  'is told anything.</p>'
              : '')
        });
      })
      .catch(function (err) { toast(err.message); });
  }

  function applyReassignment() {
    closeSheet();
    return api('/operator/suggest-reassignment', { method: 'POST', body: {
      date: state.routeDate, apply: true,
      write_key: 'rep_' + state.routeDate + '_' + Date.now()
    } }).then(function (res) {
      toast(res.applied ? (res.moved + ' delivery(s) reassigned') : (res.note || 'Nothing moved'));
      return loadBoard().then(function () { return loadPlan(); });
    }).catch(function (err) { toast(err.message); });
  }

  function assignTo(orderId, driverId, restoreSequence) {
    var board = state.board;
    var order = board && (board.orders || []).find(function (o) { return o.order_id === orderId; });
    closeSheet();
    /* AN END-STATE MUTATION (5.0H.81B): what matters is which driver this
       customer ends up with, so a lost reply is answered by reading the board
       back rather than by asking the person to tap again and hope. */
    var wantDriver = driverId || null;
    return mutate('/operator/assign', {
      order_id: orderId,
      driver_id: wantDriver,
      date: state.routeDate,
      restore_sequence: restoreSequence === undefined || restoreSequence === null
        ? undefined : restoreSequence,
      expected_revision: order ? order.revision : undefined
    }, {
      verify: function () {
        return api('/operator/assignment-board?date=' + encodeURIComponent(state.routeDate))
          .then(function (b) {
            var row = ((b && b.orders) || []).find(function (o) { return o.order_id === orderId; });
            if (!row) return false;
            return wantDriver ? row.driver_id === wantDriver : !row.driver_id;
          });
      }
    }).then(function (out) {
      if (out.state === 'COMMITTED' && out.data && out.data.undo) {
        state.lastUndo = { order_id: out.data.undo.order_id, driver_id: out.data.undo.driver_id,
          restore_sequence: out.data.undo.restore_sequence, label: out.data.customer_name };
      }
      toast(out.state === 'COMMITTED'
        ? (out.data && out.data.note) || 'Assigned'
        : mutationWords(out, 'That assignment'));
      return loadBoard();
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

  /* Swap two stops and rewrite every sequence from 1. The route drops back to
     needing approval, which is the existing behaviour for any stop edit — the
     driver's phone shows UPDATED ROUTE AVAILABLE rather than silently changing
     under them mid-day. */
  function moveStop(detail, from, to) {
    var stops = (detail.stops || []).slice();
    if (from < 0 || to < 0 || from >= stops.length || to >= stops.length) return;
    var moved = stops.splice(from, 1)[0];
    stops.splice(to, 0, moved);

    return api('/operator/routes/' + detail.route.id + '/stops', {
      method: 'POST',
      body: {
        stops: stops.map(function (st, i) {
          return { order_id: st.order_id, stop_sequence: i + 1 };
        })
      }
    }).then(function () {
      /* The arrangement just changed, so the panel above must BE the
         arrangement — not the capacity draft it was showing a moment ago. */
      toast('Stop order changed. Check YOUR ARRANGEMENT above, then APPROVE & SEND.');
      loadPlan('MANUAL');
      loadBoard();
    }).catch(function (err) { toast('Could not move that stop: ' + err.message); });
  }

  function assignSelected(driverId, byDriver) {
    if (!state.selectedOrderId) { toast('Pick an order first'); return; }
    var detail = byDriver[driverId];
    var existingStops = (detail && detail.stops) || [];
    var suggested = existingStops.length + 1;
    /* 5.0G: was a browser prompt(). A prompt cannot be cancelled cleanly on
       iOS, loses what you typed if anything re-renders, and reads like a
       browser error rather than part of the app. */
    openSheet({
      title: 'Where on the route?',
      subtitle: '1 is the first stop of the day',
      okLabel: 'ADD TO ROUTE',
      focus: '#stopPos',
      body: fieldHtml('stopPos', 'Position', String(suggested), { type: 'number', inputmode: 'numeric' }),
      onSave: function () {
        var seq = parseInt(val('stopPos'), 10);
        if (!isFinite(seq) || seq < 1) return Promise.reject(new Error('Enter a position of 1 or more.'));
        return finishAssign(driverId, detail, seq);
      }
    });
  }

  function finishAssign(driverId, detail, seq) {
    var routePromise = detail
      ? Promise.resolve(detail.route.id)
      : api('/operator/routes', {
          method: 'POST',
          body: { route_date: state.routeDate, driver_id: driverId }
        }).then(function (r) { return r.route.id; });

    routePromise.then(function (routeId) {
      return api('/operator/routes/' + routeId + '/stops', {
        method: 'POST',
        body: { order_id: state.selectedOrderId, stop_sequence: seq }
      });
    }).then(function () {
      toast('Assigned. Check YOUR ARRANGEMENT above, then APPROVE & SEND.');
      state.selectedOrderId = '';
      loadPlan('MANUAL');
      loadBoard();
    }).catch(function (err) { toast('Assign failed: ' + err.message); });
  }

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
    /* Reading what this phone is doing with its own screen needs no network, and
       neither does copying a message that is already on the screen. */
    'copy-display': 1, 'distance-copy': 1, ack: 1, 'pair-driver': 1, 'lock-now': 1 };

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
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-act]');
    if (!t) return;
    /* Only this app's own surfaces: main, and any sheet or panel it opened. */
    if (!t.closest('#main, #opSheet, .float-panel, .sheet-backdrop')) return;
    var act = t.getAttribute('data-act');
    var id = t.getAttribute('data-id');

    var key = act + '|' + (id || '');
    var now = Date.now();
    if (key === lastOpTap.key && now - lastOpTap.at < 350) { e.preventDefault(); return; }
    lastOpTap = { key: key, at: now };

    if (!READ_ONLY_ACTS[act] && state.online === false) {
      toast('OFFLINE — nothing was sent. Try again when you are back.');
      return;
    }

    if (t.tagName === 'BUTTON' && !t.disabled && !READ_ONLY_ACTS[act]) {
      t.disabled = true;
      setTimeout(function () { try { t.disabled = false; } catch (err) {} }, 900);
    }

    if (act === 'distance-open') return openDistanceSheet(id);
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
    if (act === 'avail-start') return askAvailability('PREFERRED');
    if (act === 'avail-copy') {
      var box = el('availMsg');
      if (box && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(box.value).then(
          function () { toast('Copied — send it in the group chat'); },
          function () { box.select(); });
      } else if (box) { box.select(); }
      return;
    }
    if (act === 'avail-widen') {
      return api('/operator/availability?date=' + encodeURIComponent(state.routeDate))
        .then(function (d) {
          return openConfirm({
            title: 'Widen to more drivers?',
            body: d.widen_would_ask + ' more driver(s) will be recorded as WAITING FOR REPLY. ' +
              'Anyone who has already answered is left exactly as they are.',
            detail: 'This does not send a text either — copy the message and send it yourself.',
            confirmLabel: 'YES, WIDEN'
          }, function () { return askAvailability('ALL'); });
        });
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
        return fetch('/api/operator/driver-devices?id=' + encodeURIComponent(id), {
          method: 'DELETE', headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store'
        }).then(function () {
          toast('Phone revoked');
          if (state.screen === 'today') renderToday(); else loadDevices();
        });
      });
    }
    if (act === 'revoke-dev') {
      return openConfirm({
        title: 'Revoke this device?',
        body: 'That phone loses access immediately. To come back it asks for access again and you approve it.',
        confirmLabel: 'YES, REVOKE IT',
        danger: true
      }, function () {
        return fetch('/api/operator/enroll?id=' + encodeURIComponent(id), {
          method: 'DELETE', headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store'
        }).then(function () { toast('Device revoked'); loadDevices(); });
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
    if (act === 'suggest-plan') return suggestPlan();
    if (act === 'assign-driver') return openDriverSheet(id);
    if (act === 'assign-open') return openDriverSheet(id);

    /* ---- 5.0H.49C: a stop row opens its controls when tapped ---- */
    if (act === 'stop-toggle') {
      var row = t.closest('.stoprow');
      var acts = row && row.querySelector('.stoprow-actions');
      if (acts) acts.hidden = !acts.hidden;
      return;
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
    if (act === 'plan-repair') return openRepair();
    if (act === 'repair-approve') return approveRepair();
    if (act === 'reload-where') return openReloadSheet(id);

    /* ---- 5.0H.19: the scheduling actions ---- */
    if (act === 'suggest-assignments') return suggestAssignments();
    if (act === 'pin-first') return setRoutePin(id, 'FIRST');
    if (act === 'pin-unpin') return setRoutePin(id, 'UNPIN');
    if (act === 'pin-reset') return setRoutePin(null, 'RESET');
    if (act === 'stop-earlier') return moveStop(id, 'EARLIER');
    if (act === 'stop-later') return moveStop(id, 'LATER');
    if (act === 'stop-undo-move') {
      return moveStop(id, t.getAttribute('data-dir') || 'LATER');
    }
    if (act === 'open-availability') return openAvailabilitySheet();
    if (act === 'avail-set') {
      return setDriverAvailability(t.getAttribute('data-driver'),
                                   t.getAttribute('data-response'));
    }
    if (act === 'truck-pick') {
      return setDayTruck(t.getAttribute('data-driver'), t.getAttribute('data-truck'));
    }
    if (act === 'ask-drivers') return openAskDriversSheet();
    if (act === 'ask-truck') return openAskTruckSheet(t.getAttribute('data-driver'));
    if (act === 'suggest-reassignment') return suggestReassignment();
    if (act === 'apply-reassignment') return applyReassignment();
    if (act === 'copy-ask' || act === 'copy-ask-truck') {
      var box = el(act === 'copy-ask' ? 'askText' : 'askTruckText');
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
    if (act === 'fix-driver') {
      /* One tap from "why not this driver" to the screen that fixes it. */
      closeSheet();
      return openTruckSheet(t.getAttribute('data-driver'));
    }
    if (act === 'assign-pick') {
      return assignTo(id, t.getAttribute('data-driver') || '');
    }
    if (act === 'assign-undo') {
      var u = state.lastUndo;
      if (!u) return;
      state.lastUndo = null;
      /* The POSITION comes back too, or "undo" quietly reorders the day. */
      return assignTo(u.order_id, u.driver_id || '', u.restore_sequence);
    }
    if (act === 'quick-cap') {
      /* One tap, recorded as what it is: the owner's conservative estimate.
         Never OBSERVED — nobody watched this load go on a truck. */
      var qDriver = t.getAttribute('data-driver');
      var qJun = Number(t.getAttribute('data-juniors')) || 1;
      return api('/operator/trucks', { method: 'POST', body: {
        driver_id: qDriver,
        capacity_evidence: 'ESTIMATED',
        capacity_juniors: qJun,
        evidence_note: 'Operator estimate: this truck can safely take ' + qJun +
          ' Junior' + (qJun === 1 ? '' : 's') + ' on a delivery. Nobody has ' +
          'measured a real load yet — replace this when one has actually run.'
      } })
        .then(function () {
          toast('Recorded — your estimate of ' + qJun + ' Junior' + (qJun === 1 ? '' : 's'));
          closeSheet();
          render();
        })
        .catch(function (err) { toast('Could not save: ' + err.message); });
    }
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
    if (act === 'add-revenue') return openRevenueSheet();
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
        }).catch(function (err) {
          var b = el('packetBody');
          if (b) b.innerHTML = '<p class="note-inline">Could not build it: ' +
            esc(err && err.message ? err.message : 'unknown') + '</p>';
        });
    }
    if (act === 'packet-print') { try { window.print(); } catch (e) {} return; }
    if (act === 'recovery-open') return openRecoverySheet(id);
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
    if (act === 'recovery-schedule') {
      return api('/operator/orders', { method: 'POST', body: {
        service_recovery_id: id,
        requested_date: ((el('recDate') || {}).value || '').trim() || undefined } })
        .then(function (r) {
          toast('Scheduled. It is on the day as a delivery now.');
          closeSheet(); loadOrders();
        }).catch(function (e) { toast((e && e.message) || 'That did not save.'); });
    }
    if (act === 'recovery-price') {
      var how = (el('recPrice') || {}).value || 'COMPLIMENTARY';
      var amt = ((el('recAmount') || {}).value || '').trim();
      var body = { link_recovery: { id: id, pricing_treatment: how } };
      if (how !== 'COMPLIMENTARY' && amt) body.link_recovery.charge = amt;
      return api('/operator/back-office', { method: 'POST', body: body })
        .then(function () { toast('Price recorded.'); closeSheet(); loadOrders(); })
        .catch(function (e) { toast((e && e.message) || 'That did not save.'); });
    }
    if (act === 'pay-person') return openPaySheet(id);
    if (act === 'pay-confirm') {
      var method = (el('payMethod') || {}).value || '';
      var amount = ((el('payAmount') || {}).value || '').trim();
      var reason = ((el('payReason') || {}).value || '').trim();
      var payload = { compensation_id: id, method: method };
      if (amount) { payload.amount = amount; payload.reason = reason; }
      return api('/operator/back-office', { method: 'POST', body: { pay: payload } })
        .then(function (r) {
          var d = r || {};
          if (d.already) { toast('That was already recorded as paid.'); }
          else { toast('Recorded: ' + (d.paid_display ? '$' + d.paid_display : 'paid') + '.'); }
          closeSheet(); loadBackOffice(); renderPeopleToPay({});
        }).catch(function (e) {
          toast((e && e.message) || 'That did not save.');
        });
    }
    if (act === 'cash-received') return confirmCashReceived(id);
    if (act === 'rec-accept') return decideRecommendation(t, true);
    if (act === 'rec-keep') return decideRecommendation(t, false);
    if (act === 'past-delivery') return openPastDeliverySheet(id);
    if (act === 'cancel-order') return cancelOrder(id);
    if (act === 'revenue-classify') return openClassifySheet(id);
    if (act === 'legacy-import') return openLegacyImportSheet();
    if (act === 'texts-checked') return markTextsChecked();
    if (act === 'go-avail') { state.screen = 'more:avail'; render(); return; }
    if (act === 'go-routes') {
      /* THE DAY THE BUTTON IS ABOUT (5.0H.79G). PLAN TOMORROW and the Saturday
         card opened ROUTES on whichever day it last showed. A button that knows
         its day says so; one that does not keeps the old behaviour. */
      var grd = t.getAttribute('data-date');
      if (grd) adoptRouteDate(grd);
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
    if (act === 'go-money') { state.screen = 'money'; render(); return; }
    if (act === 'go-today') { state.screen = 'today'; render(); return; }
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
      state.stageIntent = stage;
      render();
      return;
    }
    if (act === 'more-open') { state.screen = 'more:' + id; render(); return; }
    if (act === 'more-back') { state.screen = 'more'; render(); return; }
    if (act === 'back-routes') { state.screen = 'routes'; render(); return; }
    if (act === 'plan-source') { loadPlan(id); return; }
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
            ? fetch('/api/operator/enroll?id=' + encodeURIComponent(target), {
                method: 'DELETE', headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store'
              })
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
          (d.loads > 1 ? ' · ' + esc(String(d.loads)) + ' loads' : '') + '</p>';

      /* THE RELOAD, WHERE IT HAPPENS (5.0H.79G). A two-load day printed as one
         list, so the trip back to the barn was a surprise on paper too. */
      var lastLoad = null;
      (d.stops || []).forEach(function (st) {
        if (d.loads > 1 && st.load && st.load !== lastLoad) {
          out += '<p class="packet-reload"><strong>' +
            (lastLoad === null ? 'LOAD ' + esc(String(st.load))
              : 'BACK TO THE BARN. RELOAD. LOAD ' + esc(String(st.load))) +
            '</strong></p>';
          lastLoad = st.load;
        }
        out += '<div class="packet-stop' + (st.already_done ? ' packet-stop--done' : '') + '">' +
          '<p class="packet-stop-head"><strong>' + esc(String(st.stop)) + '. ' +
            esc(st.customer_name || 'Customer') + '</strong>' +
            (st.load ? '  <span class="sub">load ' + esc(String(st.load)) + '</span>' : '') +
            (st.make_good ? '  <span class="sub">MAKE-GOOD</span>' : '') +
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

    out += '<p class="sub packet-foot">Printed from HSF ' + esc(p.generated_at || '') + '. ' +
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
      if (!o) return;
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
      '<p class="sub">Price to the customer: <strong>' +
        (free ? 'FREE' : (r.charge_display ? '$' + esc(r.charge_display) : 'not decided')) +
        '</strong></p>' +
      (r.scheduled
        ? '<p class="sub"><strong>On the day already.</strong> It is a delivery on the ' +
          'route like any other.</p>'
        : '<label class="fld"><span>Which day should it go on?</span>' +
            '<input id="recDate" type="date" value="' + esc(r.requested_date || '') + '"></label>' +
          '<button type="button" class="btn btn--primary" data-act="recovery-schedule" ' +
            'data-id="' + esc(id) + '">PUT IT ON THAT DAY</button>' +
          '<p class="sub">HSF works out what it takes up in the truck from the ' +
            'piece count and the current Junior size. You do not have to.</p>') +
      '<hr>' +
      '<label class="fld"><span>Price</span>' +
        '<select id="recPrice">' +
          '<option value="COMPLIMENTARY"' + (free ? ' selected' : '') + '>Free — make-good</option>' +
          '<option value="CUSTOM_PRICE">Charge a set amount</option>' +
          '<option value="STANDARD">Charge the standard price</option>' +
        '</select></label>' +
      '<label class="fld"><span>Amount, if you are charging one</span>' +
        '<input id="recAmount" type="text" inputmode="decimal" placeholder="leave blank if free"></label>' +
      '<button type="button" class="btn btn--quiet" data-act="recovery-price" ' +
        'data-id="' + esc(id) + '">SAVE THE PRICE</button>' +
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
      '<label class="fld"><span>Why is HSF no longer doing this?</span>' +
        '<input id="recCancelReason" type="text" placeholder="only needed to cancel"></label>' +
      '<button type="button" class="btn btn--danger" data-act="recovery-cancel" ' +
        'data-id="' + esc(id) + '">CANCEL THIS MAKE-UP</button>' });
  }

  /* MARKING SOMEBODY PAID IS A STATEMENT ABOUT THE WORLD, so it is a sheet
     with a method on it rather than a one-tap toggle. The default amount is
     what is owed, because that is what usually happened; a different amount is
     allowed and then it has to say why, so the difference is a decision on the
     record rather than a discrepancy somebody finds in March. */
  function openPaySheet(compensationId) {
    openSheet({ title: 'Mark paid', okLabel: null, body:
      '<label class="fld"><span>How was it paid?</span>' +
        '<select id="payMethod">' +
          '<option value="VENMO">Venmo</option>' +
          '<option value="CASH">Cash</option>' +
          '<option value="CHECK">Check</option>' +
          '<option value="ZELLE">Zelle</option>' +
          '<option value="OTHER">Other</option>' +
        '</select></label>' +
      '<label class="fld"><span>Amount, if it was not the amount owed</span>' +
        '<input id="payAmount" type="text" inputmode="decimal" placeholder="leave blank for the full amount"></label>' +
      '<label class="fld"><span>Why the difference?</span>' +
        '<input id="payReason" type="text" placeholder="only if the amount is different"></label>' +
      '<button type="button" class="btn btn--primary" data-act="pay-confirm" ' +
        'data-id="' + esc(compensationId) + '">RECORD THE PAYMENT</button>' +
      '<p class="sub">This records that a payment happened. HSF never decides ' +
        'that on its own.</p>' });
  }

  function confirmCashReceived(custodyId) {
    api('/operator/back-office', { method: 'POST', body: {
      custody: { settle: custodyId, to: 'OWNER' } } }).then(function (r) {
      toast((r && r.amount_display)
        ? '$' + r.amount_display + ' recorded as received.'
        : 'Recorded as received.');
      loadBackOffice();
    }).catch(function () { toast('That did not save.'); });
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

  function renderPeopleToPay(d) {
    var box = el('payBody'); if (!box) return;
    api('/operator/back-office?view=people-to-pay').then(function (r) {
      var people = ((r && r.people) || []);
      if (!people.length) {
        box.innerHTML = '<section class="card"><h2>People to pay</h2>' +
          '<p class="empty">Nobody is owed anything that HSF knows about.</p></section>';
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
    }).catch(function () {
      box.innerHTML = '<section class="card"><h2>People to pay</h2>' +
        '<p class="empty">This did not load. It is not saying nobody is owed.</p></section>';
    });
  }

  function renderBackOfficeRest(d) {
    var box = el('backOfficeBody'); if (!box) return;
    var html = '';

    var cash = d.cash_with_driver || [];
    html += '<section class="card"><h2>Cash not yet with HSF</h2>';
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
  }

  function dollars(cents) {
    var n = Number(cents) || 0;
    return '$' + (n / 100).toFixed(2);
  }

  function renderMoney() {
    el('main').innerHTML =
      '<div id="moneyHead"><section class="card"><p class="empty">Loading…</p></section></div>' +
      '<div id="revBody"></div>' +
      '<h2 class="h">Per driver</h2>' +
      '<div id="driverMoneyBody"><p class="empty">Loading…</p></div>' +
      '<div id="moneyBody"><p class="empty">Loading…</p></div>' +
      /* PEOPLE TO PAY (5.0H.72). Not a payroll report — a list of people and
         one button each. Bray should never have to open a report before he can
         pay somebody. */
      '<div id="payBody"></div>' +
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
      '<div id="backOfficeBody"></div>';
    /* Neither answer has arrived yet, so neither may be claimed. */
    state.moneyTotals = null; state.moneyOpen = null; state.moneyOwedDisplay = null;
    state.moneyStates = null;
    loadRevenue();
    loadMoney(state.routeDate);
    loadExpenses();
    loadBackOffice();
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
      paintMoneyHead();

      box.innerHTML =
        '<section class="card">' +
          '<h2>' + esc(d.year) + ' HSF revenue captured</h2>' +
          '<div class="figures">' +
            '<div class="figure figure--lead"><dt>Captured</dt><dd>$' + esc(t.captured_display) + '</dd></div>' +
            '<div class="figure"><dt>Received</dt><dd>$' + esc(t.received_display) + '</dd></div>' +
            '<div class="figure ' + (t.outstanding_cents ? 'figure--warn' : '') + '">' +
              '<dt>Outstanding</dt><dd>$' + esc(t.outstanding_display) + '</dd></div>' +
            (t.needs_review_count
              ? '<div class="figure figure--bad figure--lead"><dt>Needs review</dt>' +
                '<dd>' + t.needs_review_count + ' item(s) · $' + esc(t.needs_review_display) + '</dd></div>'
              : '') +
          '</div>' +
          '<p class="sub">' + esc(t.basis) + '</p>' +
        '</section>' +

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
    '</div>';
  }

  /* Adding money that never went through a delivery. This has to be fast: the
     alternative is the owner inventing a fake order to record a real cash sale,
     which corrupts both the order book and the revenue figure. */
  function openRevenueSheet() {
    var today = HSFBusinessDate.today();
    openSheet({
      title: 'Add revenue',
      subtitle: 'Money that did not come through a delivery in this app',
      okLabel: 'SAVE',
      focus: '#r_amount',
      body:
        fieldHtml('r_date', 'Date', today, { type: 'date' }) +
        fieldHtml('r_amount', 'Amount ($)', '', { inputmode: 'decimal' }) +
        selectHtml('r_received', 'Received?', 'YES', [
          { value: 'YES', label: 'Yes — the money is in' },
          { value: 'NO', label: 'No — still owed' },
          { value: 'PARTIAL', label: 'Partly' }
        ]) +
        fieldHtml('r_part', 'If partly, how much arrived ($)', '', { inputmode: 'decimal' }) +
        selectHtml('r_method', 'Payment method', '', ['', 'CASH', 'CHECK', 'VENMO', 'ZELLE', 'OTHER']) +
        fieldHtml('r_who', 'Customer or description', '') +
        fieldHtml('r_note', 'Notes', '', { textarea: true, rows: 2 }) +
        '<p class="sub">A driver\u2019s personal tip is never HSF revenue and does not belong here.</p>',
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
            note: val('r_note') || null, source_type: 'MANUAL'
          }
        }).then(function (res) {
          toast('Recorded $' + res.amount_display);
          loadRevenue();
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
        fieldHtml('pd_amount', 'Amount ($) — leave blank to use the order', '', { inputmode: 'decimal' }) +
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
          reason: val('pd_reason')
        } }).then(function (res) {
          toast(res.already ? 'Already recorded' : 'Recorded as delivered ' + res.delivered_on);
          if (state.screen === 'orders') loadOrders();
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
          var got = Number(r.verified_cents || 0);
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
          suggested ? (Number(suggested) / 100).toFixed(2) : '', { inputmode: 'decimal' }),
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
          rest ? (Number(rest) / 100).toFixed(2) : '', { inputmode: 'decimal' }),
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
    { id: 'learn',     title: 'Guided tutorial', hint: 'What each control really does' },
    { id: 'standards', title: 'Package & pricing', hint: 'One save updates everything' },
    { id: 'preferred', title: 'Preferred drivers', hint: 'Who gets asked first' },
    { id: 'reviews',   title: 'Reviews', hint: 'Google reviews and $5 credits' },
    { id: 'photos',    title: 'Completion photos', hint: 'What drivers recorded' },
    { id: 'problems',  title: 'Problems', hint: 'Anything still open' },
    { id: 'health',    title: 'System health', hint: 'One screen: is anything wrong?' },
    { id: 'packet',    title: 'Print Saturday', hint: 'The day on paper, for when the app is not there' },
    { id: 'manualday', title: 'Record a manual day', hint: 'A Saturday HSF did not watch' },
    { id: 'notifs',    title: 'Notifications', hint: 'Get told when a follow-up is due' },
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
      var d = r && r.data;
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
  function openDistanceSheet(orderId) {
    api('/operator/distance').then(function (d) {
      var row = (d.orders || []).filter(function (o) { return o.order_id === orderId; })[0];
      if (!row) { toast('That order is no longer waiting on a price.'); renderToday(); return; }

      var working = (row.working || []).map(function (w) {
        return '<li>' + esc(w) + '</li>'; }).join('');

      var body =
        '<p class="lead">' + esc(row.customer_name || 'This customer') + '</p>' +
        '<p class="sub">' + esc(row.area || '') + '</p>' +
        '<p><strong>' + esc(row.why || '') + '</strong></p>' +
        (row.subtotal_note
          ? '<div class="note-inline"><strong>' + esc(row.subtotal_note) + '</strong></div>' : '') +
        (working ? '<details class="daydetail"><summary>HOW THAT FIGURE IS WORKED OUT</summary>' +
          '<ul class="list small">' + working + '</ul></details>' : '') +
        (row.customer_message
          ? '<label class="field"><span>The message to send them</span>' +
              '<textarea id="dq_msg" rows="4">' + esc(row.customer_message) + '</textarea>' +
            '</label>' +
            '<button type="button" class="btn btn--dark btn--big" data-act="distance-copy">' +
              'COPY THIS MESSAGE</button>'
          : '<div class="note note--warn"><strong>No automatic price for this one.</strong>' +
            '<p class="sub">Quote it yourself, or tell them HSF does not deliver that far.</p></div>') +
        '<hr>' +
        '<p class="sub">When you have an answer, record it here. Nothing changes until you do.</p>' +
        selectHtml('dq_answer', 'What happened', 'ACCEPTED', [
          { value: 'ACCEPTED', label: 'They said yes — charge ' +
            (row.proposed_fee_display || 'the fee') },
          { value: 'EDITED', label: 'Charge a different figure' },
          { value: 'WAIVED', label: 'Do not charge for the drive' }
        ]) +
        fieldHtml('dq_fee', 'The figure to charge, in dollars (only if different)', '',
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
                ? 'Recorded — the drive is not charged for'
                : 'Recorded — ' + res.fee_display + ' for the drive');
              renderToday();
            });
        }
      });
    }).catch(function (err) { toast('Could not open that: ' + err.message); });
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
          '<p class="sub">Everything a person needs to run Saturday with no app: ' +
            'who is driving, whose house, in what order, what wood, what they owe ' +
            'and what they were promised.</p>' +
          '<p class="note-inline"><strong>Print it on Friday night.</strong> ' +
            'At the barn on Saturday there is no signal, and a page you meant to ' +
            'load is a page you do not have.</p>' +
          '<label class="fld"><span>Which day</span>' +
            '<input id="packetDate" type="date" value="' +
              esc(nextSaturday()) + '"></label>' +
          '<button type="button" class="btn btn--primary btn--big" data-act="packet-load">' +
            'BUILD THE PAGE</button>' +
          '<div id="packetBody"></div>' +
        '</section>';
      return;
    }

    if (which === 'notifs') {
      var supported = ('Notification' in window) && ('serviceWorker' in navigator) &&
                      ('PushManager' in window);
      var perm = supported ? Notification.permission : 'unsupported';
      var standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
      var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

      el('main').innerHTML = head +
        '<section class="card">' +
          '<p class="sub">HSF can buzz this phone when a customer follow-up ' +
            'becomes due — about a day after a delivery, which is the one thing ' +
            'that comes up while nobody is looking at the app.</p>' +
          '<p class="sub"><strong>The notification says only ' +
            '&ldquo;HSF: a customer follow-up is due&rdquo;.</strong> No customer ' +
            'name, no number, no amount — there is nothing in the message to ' +
            'show on a lock screen, because HSF does not put anything in it.</p>' +
          (!supported
            ? '<p class="note-inline">This browser cannot do notifications. ' +
                'Everything still works; you will find the follow-up on TODAY.</p>'
            : (isIOS && !standalone
              ? '<p class="note-inline"><strong>On an iPhone this only works from ' +
                  'the Home Screen app.</strong> Share &rarr; Add to Home Screen, ' +
                  'open HSF from the icon, then come back here.</p>'
              : (perm === 'denied'
                ? '<p class="note-inline">Notifications are blocked for this site ' +
                    'in the phone\'s settings. iPhone: Settings &rarr; Apps &rarr; ' +
                    'Safari, or the app\'s own entry in Settings.</p>'
                : (perm === 'granted'
                  ? '<p class="statusstrip statusstrip--ok" id="notifState">' +
                      'NOTIFICATIONS ARE ON FOR THIS PHONE</p>' +
                    '<button type="button" class="btn btn--quiet" id="notifOff">' +
                      'Turn them off on this phone</button>'
                  : '<button type="button" class="btn btn--primary btn--big" id="notifOn">' +
                      'ENABLE NOTIFICATIONS</button>')))) +
          '<p class="sub" id="notifMsg" hidden></p>' +
          '<p class="sub">Turning this off never hides the work. A follow-up ' +
            'stays on TODAY until you record that you sent the text.</p>' +
        '</section>';

      var say = function (m) { var n = el('notifMsg'); if (n) { n.hidden = false; n.textContent = m; } };
      var onBtn = el('notifOn');
      if (onBtn) {
        onBtn.addEventListener('click', function () {
          onBtn.disabled = true; say('Asking…');
          navigator.serviceWorker.register('/operator/sw.js', { scope: '/operator/' })
            .then(function (reg) {
              return Notification.requestPermission().then(function (p) {
                if (p !== 'granted') { throw new Error('Not allowed on this phone.'); }
                return reg.pushManager.subscribe({
                  userVisibleOnly: true,
                  applicationServerKey: VAPID_PUBLIC_KEY_BYTES()
                });
              });
            })
            .then(function (sub) {
              var j = sub.toJSON();
              return api('/operator/push-subscription', { method: 'POST', body: {
                endpoint: j.endpoint, keys: j.keys,
                categories: ['CUSTOMER_FOLLOW_UP_DUE']
              } });
            })
            .then(function () { renderMoreSub('notifs'); toast('Notifications are on'); })
            .catch(function (err) {
              onBtn.disabled = false;
              say(err && err.message ? err.message : 'Could not turn them on.');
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
          }).then(function () { renderMoreSub('notifs'); toast('Notifications are off'); })
            .catch(function () { offBtn.disabled = false; say('Could not turn them off.'); });
        });
      }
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
      el('main').innerHTML = head +
        '<section class="card">' +
          '<p class="sub">For a Saturday that ran on the Google Sheet and text ' +
            'messages because the app was not available. This records what ' +
            'happened — it does not invent times, routes or positions nobody ' +
            'measured.</p>' +
          '<label class="field"><span>Which day</span>' +
            '<input id="md_date" type="date" value="' + esc(state.routeDate || todayIso()) + '"></label>' +
          '<button type="button" class="btn btn--primary" data-act="md-load">SHOW THAT DAY</button>' +
        '</section>' +
        '<div id="mdBody"></div>';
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
          '<div class="rowcard-actions">' +
            '<button type="button" class="btn btn--quiet" data-act="lock-now">LOCK NOW</button>' +
            '<button type="button" class="btn btn--danger" data-act="remove-device">REMOVE THIS DEVICE</button>' +
          '</div>' +
          '<p class="sub">LOCK NOW asks for the PIN again and keeps this phone registered. ' +
            'REMOVE THIS DEVICE signs it out for good.</p>' +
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
            return '<div class="rowcard" data-md-order="' + esc(o.order_id) + '">' +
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
                '<label class="field"><span>Money</span><select class="md-pay">' +
                  '<option value="PAID">Collected</option>' +
                  '<option value="UNPAID">Still owed</option>' +
                  '<option value="UNKNOWN">Not sure</option>' +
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
          '<p class="sub">Text to ' + esc(row.phone) + '</p>' +
          '<textarea id="thankText" rows="6" style="width:100%;font:inherit;padding:10px">' +
            esc(row.suggested_text) + '</textarea>' +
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
      var stage = d.stage || 'NOT_STARTED';

      /* The primary action, and directly under it what it will actually do.
         The old button said "OPEN THE ROUND (mark everyone PENDING)", which
         told the owner neither who would be asked nor that nothing gets sent. */
      var primary;
      if (stage === 'NOT_STARTED') {
        primary =
          '<button type="button" class="btn btn--primary btn--big" data-act="avail-start">' +
            'START AVAILABILITY CHECK</button>' +
          '<p class="sub">Records the preferred drivers as waiting for a reply. ' +
            'It does not send the group text. Copy and send the text, then record each answer.</p>';
      } else {
        primary =
          '<div class="note-inline"><strong>Preferred drivers asked' +
            (d.asked_at ? ' at ' + esc(prettyClock(d.asked_at)) : '') + '.</strong> ' +
            (d.widen_after
              ? 'Wait until ' + esc(prettyClock(d.widen_after)) + ', or widen now if you need more coverage.'
              : 'Widen if you need more coverage.') +
          '</div>' +
          (d.widen_would_ask
            ? '<button type="button" class="btn btn--dark" data-act="avail-widen">' +
                'WIDEN TO MORE DRIVERS (' + d.widen_would_ask + ')</button>'
            : '<p class="sub">Everyone on the roster has been asked.</p>');
      }

      el('availBody').innerHTML =
        '<div class="card">' +
          '<h3>' + esc(d.delivery_date) + '</h3>' +
          '<p class="sub">Proposed start <strong>' + esc(prettyTime(d.proposed_start)) + '</strong>' +
            ' · expected done about <strong>' + esc(prettyTime(d.estimated_end)) + '</strong></p>' +
          '<p class="sub">' + esc(d.note_for_operator) + '</p>' +
        '</div>' +

        '<div class="card">' +
          '<h3>1. Send this in the group chat</h3>' +
          '<textarea class="msgbox" id="availMsg" rows="4">' + esc(d.group_message) + '</textarea>' +
          '<button type="button" class="btn btn--dark btn--sm" data-act="avail-copy">COPY THE MESSAGE</button>' +
        '</div>' +

        '<div class="card">' +
          '<h3>2. Record who you asked</h3>' +
          primary +
        '</div>' +

        '<div class="card">' +
          '<h3>3. Record the answers</h3>' +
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

  function askAvailability(scope) {
    return api('/operator/availability', {
      method: 'POST',
      body: {
        date: state.routeDate, scope: scope || 'PREFERRED',
        requested_start: '08:00', estimated_end: '15:00'
      }
    }).then(function (r) {
      /* Never says "sent". It changed a database column, and the wording says
         exactly that. */
      toast(r.marked_waiting + ' driver(s) recorded as waiting for a reply — no text was sent.');
      loadAvailability();
    }).catch(function (err) { toast('Failed: ' + err.message); });
  }

  function loadReviews() {
    api('/operator/reviews').then(function (d) {
      el('revBody').innerHTML =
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
                  (m.confidence ? ' <span class="pill">' + esc(m.confidence) + '</span>' : '') + '</td>' +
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

  function loadRoster() {
    api('/operator/driver-devices').then(function (dd) {
      state.driverDevices = (dd && dd.devices) || [];
    }).catch(function () { state.driverDevices = state.driverDevices || []; })
    .then(function () { return api('/operator/roster'); }).then(function (d) {
      state.roster = d.drivers;
      el('rosterBody').innerHTML =
        '<p class="sub">' + d.counts.total + ' active · ' + d.counts.ready + ' READY · ' +
          d.counts.needs_training + ' need training · ' + d.counts.paired + ' phone(s) paired</p>' +
        '<table class="grid"><tr><th>Driver</th><th>Group</th><th>Training</th><th>Phone</th><th>Actions</th></tr>' +
        d.drivers.map(function (r) {
          return '<tr><td><b>' + esc(r.display_name) + '</b>' + (r.notes ? '<br><span class="sub">' + esc(r.notes) + '</span>' : '') + '</td>' +
            '<td>' + (r.preferred_group ? '<span class="pill pill--assigned">PREFERRED</span>' : '<span class="pill">—</span>') +
              '<br><span class="sub">' + esc(roleLabel(r)) + '</span></td>' +
            /* A splitter has no delivery training status and no phone to pair,
               so the row does not offer either. Showing MARK TRAINED next to
               someone who does not drive is how wrong data gets entered. */
            (drivesRole(r)
              ? '<td><span class="pill ' + (r.training_status === 'READY' ? 'pill--assigned' : 'pill--bad') + '">' +
                  (r.training_status === 'READY' ? 'TRAINED / READY' : 'NEEDS TRAINING') + '</span></td>' +
                /* ONE PHONE IS NORMAL. TWO IS AN EXCEPTION (5.0H.63).

                   `device_count` has been on this row since pairing became
                   automatic, and this cell ignored it: a driver with one phone
                   and a driver with three both read PAIRED.

                   TODAY calls out a SECOND phone for the first 24 hours after
                   it pairs, deliberately — a standing alert for every phone the
                   owner issued himself is how that screen stops meaning
                   anything. But after a day the duplicate goes quiet, and this
                   list was the only remaining place it could show. Anyone who
                   knows a driver's name can pair a phone; that trade is only
                   acceptable while a second one is visible somewhere. */
                '<td>' + (Number(r.device_count) > 1
                    ? '<span class="pill pill--bad">' + Number(r.device_count) + ' PHONES</span>'
                    : (r.device_count ? '<span class="pill pill--assigned">PAIRED</span>'
                                      : '<span class="pill pill--bad">NOT PAIRED</span>')) +
                  /* Each phone by name, each with its own Revoke — the owner's
                     one control now that phones pair themselves. */
                  ((state.driverDevices || []).filter(function (v) { return v.driver_id === r.id && v.active; })
                    .map(function (v) {
                      return '<div class="sub" style="margin-top:4px">' + esc(v.label || 'phone') +
                        ' <button type="button" class="btn btn--quiet btn--sm" data-act="revoke-driver-dev" ' +
                        'data-id="' + esc(v.id) + '">Revoke</button></div>';
                    }).join('')) + '</td>' +
                '<td><button type="button" class="btn btn--primary btn--sm" data-act="pair-driver" data-id="' + esc(r.id) + '">PAIR PHONE</button>' +
                  (r.training_status === 'READY'
                    ? '<button type="button" class="btn btn--quiet btn--sm" data-act="mark-needs-training" data-id="' + esc(r.id) + '">MARK NEEDS TRAINING</button>'
                    : '<button type="button" class="btn btn--ok btn--sm" data-act="mark-trained" data-id="' + esc(r.id) + '">MARK TRAINED</button>') +
                '</td>'
              : '<td><span class="pill">—</span></td>' +
                '<td><span class="pill">—</span></td>' +
                '<td><span class="sub">Splitter — not a delivery driver</span></td>') +
            '</tr>';
        }).join('') + '</table>';
      /* THE TRUCKS, ON THE SCREEN CALLED "DRIVERS & TRUCKS" (5.0H.24A).

         It listed drivers and no trucks at all. Every fact a driver had given
         about their vehicle was stored and shown nowhere except inside one
         driver's own edit sheet, so there was no way to look at the fleet and
         see which trucks HSF actually knows the size of.

         Identity and planning capacity sit on the same card and are visibly
         different things — which is the whole point. A truck can be completely
         described and still be unusable for planning, and that is exactly the
         state Bowman's and Sawyer's are in. */
      loadTruckList();
    }).catch(function (err) { el('rosterBody').innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
  }

  function loadTruckList() {
    api('/operator/trucks').then(function (d) {
      var host = el('rosterBody');
      if (!host) return;
      var rows = (d.drivers || []).filter(function (r) { return r.profile; });
      if (!rows.length) return;
      host.innerHTML += '<h3 class="h" style="margin-top:18px">Trucks</h3>' +
        '<p class="sub">What a truck IS and what it can safely carry are ' +
        'different facts. A truck can be fully described and still not be ' +
        'usable for planning.</p>' +
        rows.map(function (r) {
          var p = r.profile || {};
          var known = p.capacity_display && p.capacity_display !== 'Not set';
          return '<div class="rowcard">' +
            '<div class="rowcard-top"><strong>' + esc(r.driver_name) + '</strong>' +
              '<span class="pill ' + (known ? 'pill--ok' : 'pill--warn') + '">' +
                (known ? esc(p.capacity_display) : 'CAPACITY NOT SET') + '</span></div>' +
            (p.identity
              ? '<p class="rowcard-meta">' + esc(p.identity) + '</p>'
              : '<p class="rowcard-meta sub">No truck details on file yet.</p>') +
            (p.configuration
              ? '<p class="rowcard-meta sub">' + esc(p.configuration) + '</p>' : '') +
            '<p class="rowcard-meta">Planning capacity: <strong>' +
              esc(p.capacity_display || 'Not set') + '</strong>' +
              (p.capacity_basis ? ' <span class="sub">\u00b7 ' + esc(p.capacity_basis) +
                '</span>' : '') + '</p>' +
            (known ? ''
              : '<div class="rowcard-actions">' +
                  '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
                    'data-driver="' + esc(r.driver_id) + '" data-juniors="1">ABOUT 1 JUNIOR</button>' +
                  '<button type="button" class="btn btn--ok btn--sm" data-act="quick-cap" ' +
                    'data-driver="' + esc(r.driver_id) + '" data-juniors="2">ABOUT 2 JUNIORS</button>' +
                  '<button type="button" class="btn btn--primary btn--sm" ' +
                    'data-act="fix-truck" data-id="' + esc(r.driver_id) + '">FULL TRUCK SETUP</button>' +
                '</div>') +
          '</div>';
        }).join('');
    }).catch(function () { /* the roster above is still useful without this */ });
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

  function openMessageSheet(row) {
    var existing = el('msgSheet');
    if (existing) existing.remove();

    var isAck = row.kind === 'ACKNOWLEDGMENT';
    var isUpdate = row.kind === 'DAY_BEFORE_UPDATE';
    var variants = row.variants || [];
    var chosen = 0;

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
       person; it is deliberately not in the message. */
    box.innerHTML =
      /* "DAY-BEFORE UPDATE" WAS WRONG FOR A FIRST MESSAGE (5.0H.67). Nothing is
         being updated — this is the first thing the customer hears about
         tomorrow, and calling it an update reads as though they already know. */
      '<h2>' + (isAck ? 'Acknowledge the order'
                      : (isUpdate ? 'Tell them it changed'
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
                esc(clock(row.range_start_min)) + ' – ' + esc(clock(row.range_end_min)) +
                '</strong></div>'
              : '') +
          '</div>'
        : '') +

      /* A CARD THAT CANNOT STATE A TRUTHFUL TIME SAYS SO INSTEAD OF GUESSING. */
      (row.needs_review
        ? '<div class="note-inline note-inline--warn"><strong>THIS ONE NEEDS YOU</strong><br>' +
            esc(row.review_reason || row.recommended_action || '') + '</div>'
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
                esc(row.delivery_date) + '</strong><br>' +
                '<span class="sub">not mentioned in this text</span></div>'
              : '') +
          '</div>' +
          (variants.length > 1
            ? '<div class="variantrow">' + variants.map(function (v, i) {
                return '<button type="button" class="btn btn--quiet btn--sm variantbtn' +
                  (i === 0 ? ' variantbtn--on' : '') + '" data-variant="' + i + '">' +
                  esc(v.label) + '</button>';
              }).join('') + '</div>'
            : '')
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
          '<p class="sub">Copies the words, then opens Messages to ' +
            esc(row.customer_first_name || 'them') + '. Hold and paste.</p>'
        : (row.phone === null || row.phone === undefined ? ''
            : '<p class="note-inline">There is no usable phone number on this ' +
              'order, so HSF cannot open Messages. Copy the text and send it ' +
              'however you reach them.</p>')) +
      '<button type="button" class="btn ' + (row.phone_ok ? 'btn--quiet' : 'btn--primary btn--big') +
        '" id="msgCopy">COPY TEXT</button>' +
      '<p class="sub"><strong>HSF does not send this.</strong> Send it yourself from Google Voice ' +
        'or Messages, then tap below — that records what actually happened.</p>' +
      '<button type="button" class="btn btn--ok btn--big" id="msgSent">' +
        (isAck ? 'I SENT THIS TEXT' : 'I SENT IT') + '</button>' +
      '<p class="sub" id="msgState" hidden></p>' +
      '<button type="button" class="btn btn--quiet" id="msgClose">Not now</button>';
    document.body.appendChild(box);

    Array.prototype.forEach.call(box.querySelectorAll('[data-variant]'), function (btn) {
      btn.addEventListener('click', function () {
        chosen = Number(btn.getAttribute('data-variant'));
        el('msgText').value = variants[chosen].text;
        Array.prototype.forEach.call(box.querySelectorAll('.variantbtn'), function (b) {
          b.classList.toggle('variantbtn--on', b === btn);
        });
      });
    });

    var textBtn = el('msgText2');
    if (textBtn) {
      textBtn.addEventListener('click', function () {
        var text = el('msgText').value;
        var digits = String(row.phone || '').replace(/\D/g, '');
        if (digits.length === 11 && digits.charAt(0) === '1') digits = digits.slice(1);
        if (digits.length < 10) { toast('No usable number on this order'); return; }
        var go = function () {
          try { window.location.href = 'sms:' + digits; }
          catch (e) { toast('Could not open Messages. The text is copied — send it by hand.'); }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(go, function () {
            /* THE ONE CASE WHERE MESSAGES MUST NOT OPEN. An addressed blank
               message the sender has to retype from memory is exactly the trap
               copy-first exists to avoid. */
            toast('Could not copy the message. Copy it by hand first, then text them.');
          });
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
      sent.disabled = true;
      sent.textContent = 'RECORDING…';

      api('/operator/messages-due', {
        method: 'POST',
        body: {
          order_id: row.order_id, type: row.type,
          route_stop_id: row.route_stop_id || null,
          body_text: el('msgText').value,
          /* THE RANGE ON THIS SCREEN, not one recomputed on the server from a
             route that may already have moved (5.0H.67). What gets recorded has
             to be what the customer was actually told, because that is what a
             later change is judged against. */
          range_start_min: row.range_start_min === undefined ? null : row.range_start_min,
          range_end_min: row.range_end_min === undefined ? null : row.range_end_min,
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
        sent.textContent = res.already ? 'ALREADY RECORDED' : 'RECORDED';
        toast(res.already ? 'Already recorded as sent' : 'Recorded as sent');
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
          toast('Could not reach HSF. Nothing was recorded.');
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
        '<div class="sheet-actions">' +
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

    var okBtn = back.querySelector('[data-sheet-ok]');
    if (!okBtn) {
      /* A pick-one sheet has no SAVE: choosing IS the action. */
      document.body.appendChild(back);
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
  if (device && device.token) showPin(); else showEnroll();
})();
