/* High School Firewood Driver Tool
   Offline-first PWA. No frameworks, no CDN, no backend.
   SOP content lives in sop-data.js. */

(function () {
  'use strict';

  var SOP = window.HSF;

  /* =============================================================
     Utilities
     ============================================================= */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(id) { return document.getElementById(id); }

  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function uid() {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /* Money: always two decimals so the operator can reconcile without guessing. */
  function money(n) {
    var v = Number(n);
    if (!isFinite(v)) v = 0;
    return v.toFixed(2);
  }
  function parseMoney(s) {
    var v = parseFloat(String(s === null || s === undefined ? '' : s).replace(/[^0-9.\-]/g, ''));
    return isFinite(v) ? v : 0;
  }
  /* Money math lives in pricing.js (shared with the Node regression tests).
     Integer cents. The no-stacking discount is rounded half-up and SUBTRACTED,
     which is what the website quotes and what the Revenue Track banks
     ($39 -> $38.02, $109 -> $106.27, $295 -> $287.62), and v3 restores the
     approved custom-order formula the second pass wrongly removed. */
  var Pricing = window.HSF.pricing;
  var roundHalfUp = Pricing.roundHalfUp;
  var toCents = Pricing.toCents;
  var fromCents = Pricing.fromCents;
  var dumpedTotalCents = Pricing.dumpedTotalCents;

  /* THE DUMP RULE IS pricing.js's (LD-6, 2026-09-29): the same serviceTotalCents
     the server's repricing calls, fed the service this stop ended up with and
     whether a dump was decided at the door. */
  function serviceCents(s, baseCents) {
    return Pricing.serviceTotalCents(baseCents, s && s.service, !!(s && s.atDoorDump));
  }

  /* Per-stop standards context (v4): every stop is stamped with the package
     standards it was created under, so an Operator Settings change can never
     silently reprice or retarget a delivery already in progress. Pass the
     stop's stamped packages to these helpers; omit for current settings. */
  function stdPk(s) {
    return (s && s.std && s.std.packages) ? s.std.packages : settings.packages;
  }
  function customTotalCentsNow(count, pkgs) { return Pricing.customTotalCents(count, pkgs || settings.packages); }
  function seniorPriceCentsNow(pkgs) { return Pricing.seniorPriceCents(pkgs || settings.packages); }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function nowHHMM() {
    var d = new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function hhmmToMinutes(hhmm) {
    if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return null;
    var p = hhmm.split(':');
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }

  function minutesToHHMM(m) {
    m = ((m % 1440) + 1440) % 1440;
    return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
  }

  function fmtTime12(hhmm) {
    var m = hhmmToMinutes(hhmm);
    if (m === null) return '';
    var h = Math.floor(m / 60), mi = m % 60;
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ':' + pad2(mi) + ' ' + ap;
  }

  function addMinutes(hhmm, delta) {
    var m = hhmmToMinutes(hhmm);
    if (m === null) return '';
    return minutesToHHMM(m + delta);
  }

  /* Pre-arrival greeting uses MORNING/AFTERNOON/EVENING (Driver SOP s6).
     Absent-customer texts use MORNING/AFTERNOON only. */
  function partOfDay(hhmm, allowEvening) {
    var m = hhmmToMinutes(hhmm);
    if (m === null) m = hhmmToMinutes(nowHHMM());
    if (m < 12 * 60) return 'MORNING';
    if (allowEvening && m >= 17 * 60) return 'EVENING';
    return 'AFTERNOON';
  }

  function firstNameOf(full) {
    var s = String(full || '').trim();
    if (!s) return '';
    return s.split(/\s+/)[0];
  }

  function fmtClock(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return fmtTime12(pad2(d.getHours()) + ':' + pad2(d.getMinutes()));
  }

  /* =============================================================
     Storage
     ============================================================= */

  var SETTINGS_KEY = 'hsf_driver_settings_v1';
  var SHIFT_KEY = 'hsf_driver_shift_v1';
  /* Last boot outcome, for the diagnostics screen. No customer data ever. */
  var BOOTLOG_KEY = 'hsf_driver_bootlog_v1';
  /* sessionStorage, deliberately: preview should not survive the app being
     closed and reopened by a real driver. */
  var PREVIEW_KEY = 'hsf_driver_preview_v1';

  /* Recovered from the Google review QR embedded in HSF_Driver_SOP_Version_2_1.docx. */
  var OFFICIAL_REVIEW_LINK =
    'https://g.page/r/CfjM3MezTkQxEBM/review?utm_source=gbp&utm_medium=reviews&utm_campaign=qr';

  /* Official Zelle enrolment, decoded from the owner-supplied HSF_Zelle_QR.jpeg.
     The QR payload names exactly this token and business name. */
  var OFFICIAL_ZELLE_EMAIL = 'highschool.firewood@gmail.com';
  var ZELLE_BUSINESS_NAME = 'HIGH SCHOOL FIREWOOD LLC';

  /* Default operator number. Editable in Settings if the operator changes. */
  var DEFAULT_OPERATOR_PHONE = '(404) 555-0188';

  /* Shown under Settings so the owner can confirm which build a phone runs. */
  var APP_BUILD = 'Driver build 4.22.0';
  /* Release card (Settings → About) — the owner's on-phone check that a
     deployment actually reached this phone. Short by design: build, cache,
     release label. Update together with the cache name and the SW marker. */
  var APP_RELEASE = 'ONE DRIVER TRUTH — SEP 12';

  function defaultSettings() {
    return {
      configured: false,
      settingsVersion: 3,
      driverName: '',
      operatorName: 'Operator',
      operatorPhone: DEFAULT_OPERATOR_PHONE,
      zelleRecipient: OFFICIAL_ZELLE_EMAIL,
      venmoHandle: '',
      reviewLink: OFFICIAL_REVIEW_LINK,
      loadLocation: '',
      operatorPin: '3131',
      truck: { year: '', make: '', model: '', trim: '', cab: '', bed: '', notes: '', maxWeight: '' },
      pkgRev: 1,
      pkgRevAt: 0,
      pkgSig: '',
      packages: {
        FRESHMAN: { count: SOP.PACKAGE_DEFAULTS.FRESHMAN.count, price: SOP.PACKAGE_DEFAULTS.FRESHMAN.price },
        SOPHOMORE: { count: SOP.PACKAGE_DEFAULTS.SOPHOMORE.count, price: SOP.PACKAGE_DEFAULTS.SOPHOMORE.price },
        JUNIOR: { count: SOP.PACKAGE_DEFAULTS.JUNIOR.count, price: SOP.PACKAGE_DEFAULTS.JUNIOR.price }
      }
    };
  }

  /* Bump the package-standards revision whenever counts/prices change, so a
     driver can tell at a glance which standards a phone is running. */
  function checkPkgRev() {
    var sig = JSON.stringify(settings.packages);
    if (!settings.pkgSig) {
      settings.pkgSig = sig;
      if (!settings.pkgRevAt) settings.pkgRevAt = Date.now();
      saveSettings();
      return;
    }
    if (settings.pkgSig !== sig) {
      settings.pkgRev = (settings.pkgRev || 1) + 1;
      settings.pkgRevAt = Date.now();
      settings.pkgSig = sig;
      saveSettings();
    }
  }

  function fmtDateShort(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var M = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return M[d.getMonth()] + ' ' + d.getDate();
  }

  /* The active package standards, shown before a route so the operator can
     verify a phone is running the current counts/prices. */
  function standardsHtml() {
    var p = settings.packages;
    return '<div class="note note--info small">' +
      '<strong>Active standards (rev ' + (settings.pkgRev || 1) +
      (settings.pkgRevAt ? ', ' + esc(fmtDateShort(settings.pkgRevAt)) : '') + '):</strong> ' +
      'Freshman ' + p.FRESHMAN.count + ' pc / $' + esc(money(p.FRESHMAN.price)) +
      ' · Sophomore ~' + p.SOPHOMORE.count + ' pc / $' + esc(money(p.SOPHOMORE.price)) +
      ' · Junior ~' + p.JUNIOR.count + ' pc / $' + esc(money(p.JUNIOR.price)) +
      ' · Senior = 3 Junior loads (' + Pricing.seniorTotalCount(p) + ' pc / $' + esc(money(fromCents(seniorPriceCentsNow()))) + ')' +
      '</div>';
  }

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return (v && typeof v === 'object') ? v : fallback;
    } catch (e) {
      return fallback;
    }
  }

  var storageWarned = false;
  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      if (!storageWarned) {
        storageWarned = true;
        toast('Could not save to this phone’s storage');
      }
      return false;
    }
  }

  var settings = (function () {
    var s = readJSON(SETTINGS_KEY, null);
    var d = defaultSettings();
    if (!s) return d;
    /* Read the stored version BEFORE the merge — the merge would fill it from
       the defaults and silently skip the migration. */
    var storedVersion = s.settingsVersion || 1;
    /* Merge so a new field added later does not break an old saved shift. */
    Object.keys(d).forEach(function (k) {
      if (s[k] === undefined) s[k] = d[k];
    });
    d.packages && Object.keys(d.packages).forEach(function (k) {
      if (!s.packages) s.packages = {};
      if (!s.packages[k]) s.packages[k] = d.packages[k];
    });
    /* One-time v2 migration: first-pass installs predate the official Zelle
       enrolment and the default operator number. Fill blanks once; after
       this, whatever the operator saves in Settings wins. */
    if (storedVersion < 2) {
      if (!s.operatorPhone) s.operatorPhone = DEFAULT_OPERATOR_PHONE;
      if (!s.zelleRecipient) s.zelleRecipient = OFFICIAL_ZELLE_EMAIL;
      s.settingsVersion = 2;
      writeJSON(SETTINGS_KEY, s);
    }
    if (storedVersion < 3) {
      if (!s.operatorPin) s.operatorPin = '3131';
      if (!s.truck || typeof s.truck !== 'object') s.truck = d.truck;
      s.settingsVersion = 3;
      writeJSON(SETTINGS_KEY, s);
    }
    return s;
  })();

  function saveSettings() { writeJSON(SETTINGS_KEY, settings); }

  function newShift() {
    return {
      startedAt: null,
      /* The business day (Georgia time) the START was tapped on (livefix-3-store-4). */
      startedDay: null,
      driverName: settings.driverName || '',
      startChecklist: {},
      startRouteSent: false,
      startRouteEta: '',
      startRouteCustomerId: '',
      startRouteCustomerName: '',
      truckConfirmed: false,
      truckConfirmedLabel: '',
      truckPrevLabel: '',
      truckChangeReason: '',
      truckChangeImpact: '',
      opPinEntry: '',
      opPinNew: '',
      stops: [],
      endChecklist: {},
      endedAt: null,
      /* 5.0H.66 — WHERE THE TRUCK ACTUALLY ENDED UP, confirmed by somebody who
         was there. Null until they say so; never filled in by navigating to a
         screen, and never guessed from the planned destination. */
      returnConfirmedAt: null,
      returnKind: '',            // BARN | HANDOFF
      returnLabel: '',
      returningTo: settings.loadLocation || '',
      reviewsExpectedOverride: '',
      extraIssues: '',
      helpIssue: '',
      helpDecision: '',
      calcCount: '',        // legacy (v2); migrated into calcLoads
      calcLoads: [],
      calcAdj: 0,
      calcDumped: false,
      calcOperatorTotal: '',
      refQuery: '',
      /* 5.0F: the optional barn load count. Always local-first, never a gate. */
      loadCheck: { loads: [], adj: 0, reported: false, skipped: false },
      /* 5.0G: a counter that counts and nothing else. */
      quickCount: { loads: [], adj: 0 },
      /* 5.0D: the number typed into THIS LOAD before ADD TO TOTAL is tapped.
         Without this a crash mid-count lost a wheelbarrow the driver had
         already counted but not yet added. */
      loadDrafts: {},
      /* THE DAY'S LOADS (5.0H.18, Gate 4).

         Keyed by load index: { startedAt, confirmedAt, leftBarnAt, returnedAt }.
         Local first, like every other thing the driver does — the barn has no
         signal and a truck does not wait for a POST. Each one is mirrored to
         the server when there is a network, and the server deduplicates on the
         write key. */
      loads: {}
    };
  }

  function normalizeShiftObj(sh) {
    var d = newShift();
    Object.keys(d).forEach(function (k) { if (sh[k] === undefined) sh[k] = d[k]; });
    if (!Array.isArray(sh.stops)) sh.stops = [];
    sh.stops.forEach(function (s) { normalizeStop(s); });
    /* v2 -> v3: the calculator's single count becomes one recorded load. */
    if (!Array.isArray(sh.calcLoads)) sh.calcLoads = [];
    var legacy = parseInt(sh.calcCount, 10) || 0;
    if (legacy > 0 && !sh.calcLoads.length) { sh.calcLoads = [legacy]; sh.calcCount = ''; }
    return sh;
  }

  var realShift = normalizeShiftObj(readJSON(SHIFT_KEY, null) || newShift());
  var shift = realShift;

  /* ---- Truck profile + Operator Settings gate (v4) ---- */

  /* In-memory only: relocks every launch. Deterrence, not bank security. */
  var opUnlocked = false;

  function truckProfile() {
    if (practiceState.active) {
      if (!practiceState.truck) practiceState.truck = JSON.parse(JSON.stringify(settings.truck));
      return practiceState.truck;
    }
    return settings.truck;
  }

  function truckLabel(t) {
    t = t || truckProfile();
    var parts = [t.year, t.make, t.model, t.trim, t.cab, t.bed ? t.bed + ' bed' : ''].filter(function (x) { return String(x || '').trim(); });
    return parts.join(' ') || 'No truck set';
  }

  /* LOCAL DESCRIPTION IS NOT READINESS (5.0H.13, finding A).

     This used to gate READY on a locally-typed year/make/model. The server has
     never seen those fields, and a year/make/model has never been a capacity —
     so a driver could be READY on their own phone while the Operator's board
     said CAPACITY UNKNOWN and approval refused the day. Two truths, and the
     phone was confidently showing the wrong one.

     It still answers "has this driver described their truck at all", which is
     all it was ever entitled to say. Whether the day can be planned is the
     server's answer, read through HSF.shared. */
  function truckUsable(t) {
    t = t || truckProfile();
    return !!(String(t.year || '').trim() && String(t.make || '').trim() && String(t.model || '').trim());
  }

  /* The one that decides anything operational. Falls back to the local answer
     only when this phone has never been paired — an unpaired phone has no
     server truth to defer to. */
  /* ---- Practice Mode state ----
     Its own storage key, so simulated customers can never leak into the real
     shift history, and a practice run survives refresh/offline like real work. */
  var PRACTICE_KEY = 'hsf_driver_practice_v1';
  var practiceState = readJSON(PRACTICE_KEY, null) ||
    { active: false, scenario: null, shift: null, results: {} };
  if (!practiceState.results) practiceState.results = {};
  if (practiceState.active) {
    practiceState.shift = normalizeShiftObj(practiceState.shift || newShift());
    shift = practiceState.shift;
  }

  function savePractice() { writeJSON(PRACTICE_KEY, practiceState); }

  /* TUTORIAL MODE (5.0H.63) — a Practice scenario that is allowed to open
     Messages, to the reserved fictitious number and to nothing else.
     It is a flag ON practice rather than a second mode, so every isolation
     guard already written for Practice — no events, no checkpoints, no
     revenue, no location, no learning, no route acceptance — applies to it
     without being re-derived. There is exactly one behaviour that differs, and
     it is the one being taught. */
  function tutorialActive() {
    return !!(practiceState.active && practiceState.tutorial);
  }

  /* ---- Timing analytics (v3) ----
     Lightweight local record per completed stop so HSF can learn real service
     times. Deliberately contains NO customer name, phone, or address, and it
     survives the end-of-shift customer-data wipe. Practice writes nothing. */
  var TIMING_KEY = 'hsf_driver_timing_v1';

  /* A STOP THE SERVER SAYS IS DONE, THAT THIS PHONE NEVER FINISHED (4.20.5, livefix-2).

     After a re-download, a reinstall or another device, a COMPLETE stop arrives with no local result: no payment
     method, no completion time. Reading that as "UNPAID" put "Payment: UNPAID $295.00" in front of a driver for
     a stop that was paid, and invited him to collect twice. This phone has no payment record for such a stop, so
     it prints none: it says HSF recorded it, and shows the payment only if the SERVER sent the one it recorded.
     A stop this driver finished (or marked UNPAID) on this phone has a local result and is never this case. */
  function serverOnlyDone(s) {
    /* sharedStopId = the stop came from the server's route; no payMethod and no completedAt = this phone never
       finished it (finish-stop stamps completedAt on every stop a driver finishes here, free deliveries too). The
       serverDone flag is deliberately NOT required: a phone that laid these stops down on 4.20.3 / 4.20.4 never
       got it, and must stop printing UNPAID the moment it runs this build. */
    return !!(s && s.status === 'COMPLETE' && s.sharedStopId && s.result &&
      !s.result.payMethod && !s.result.completedAt);
  }
  function serverPayLine(s) {
    var p = s && s.serverPay;
    var m = p && p.method ? String(p.method).toUpperCase() : '';
    if (!m) return '';
    if (m === 'UNPAID') return 'UNPAID $' + money(fromCents(stopDueCents(s)));
    return m + ((p.cents === null || p.cents === undefined || p.cents === '') ? '' : ' $' + money(fromCents(Number(p.cents))));
  }

  function recordTiming(s) {
    if (practiceState.active) return;
    if (serverOnlyDone(s)) return;   // HSF holds this stop's record; nothing of ours to time
    var list = readJSON(TIMING_KEY, []);
    if (!Array.isArray(list)) list = [];
    var arrived = s.flow.arrivedAt || null;
    var done = s.result.completedAt || Date.now();
    list.push({
      at: done,
      driver: shift.driverName || '',
      pkg: s.pkg,
      service: s.service + (s.atDoorDump ? ' (at-door dump)' : ''),
      originalPkg: (s.change && s.change.status === 'RECORDED' && s.change.original) ? s.change.original.pkg : '',
      arrivedAt: arrived,
      completedAt: done,
      minutes: arrived ? Math.round((done - arrived) / 60000) : null,
      pieces: stopTotalPieces(s),
      loadEntries: stopLoadEntryCount(s),
      present: s.flow.present !== false,
      payment: s.result.payMethod || 'UNPAID',
      flags: [
        s.status === 'CANCELED' ? (s.canceledAfterUnload ? 'CANCELED_AFTER_UNLOAD' : 'CANCELED') : '',
        (s.change && s.change.status === 'RECORDED' && s.change.type !== 'CANCEL') ? 'CHANGED' : '',
        (String(s.result.issue || '').trim() && String(s.result.issue).trim().toUpperCase() !== 'NONE') ? 'ISSUE' : ''
      ].filter(Boolean).join('+') || 'NONE'
    });
    if (list.length > 400) list = list.slice(-400);
    writeJSON(TIMING_KEY, list);
  }

  /* ---- Outbox: required-message reliability (v4) ----
     Every operator-facing required message is tracked PENDING SEND until the
     driver explicitly confirms it sent. Copy never marks sent; opening the
     share sheet never marks sent. The real outbox survives the end-of-shift
     wipe (messages are still owed); Practice Mode uses an isolated list. */
  var OUTBOX_KEY = 'hsf_driver_outbox_v1';
  var outbox = readJSON(OUTBOX_KEY, []);
  if (!Array.isArray(outbox)) outbox = [];

  function obList() {
    if (practiceState.active) {
      if (!Array.isArray(practiceState.outbox)) practiceState.outbox = [];
      return practiceState.outbox;
    }
    return outbox;
  }
  function obSave() {
    if (practiceState.active) savePractice();
    else writeJSON(OUTBOX_KEY, outbox);
  }
  function obPending() {
    return obList().filter(function (e) { return e.status === 'PENDING'; });
  }
  function obEntry(id) {
    var list = obList();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  /* Add, or refresh the text of an existing PENDING entry of the same
     type+stop (a regenerated message replaces its pending predecessor). */
  function obAdd(type, text, meta) {
    meta = meta || {};
    var list = obList();
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e.status === 'PENDING' && e.type === type && (e.stopId || '') === (meta.stopId || '')) {
        e.text = text;
        if (meta.customer) e.customer = meta.customer;
        obSave();
        return e;
      }
    }
    /* v4.4.2: an identical message already confirmed SENT is done — FINISH
       STOP / CONTINUE TO ROUTE after a proper share-and-confirm must not
       spawn a duplicate PENDING copy. A changed text still creates a new
       entry, so a genuinely different message is never suppressed. */
    for (var j = 0; j < list.length; j++) {
      var se = list[j];
      if (se.status === 'SENT' && se.type === type &&
          (se.stopId || '') === (meta.stopId || '') && se.text === text) {
        return se;
      }
    }
    var entry = {
      id: uid(), type: type, text: text,
      stopId: meta.stopId || '', customer: meta.customer || '',
      createdAt: Date.now(), status: 'PENDING', sentAt: null
    };
    list.push(entry);
    obSave();
    return entry;
  }
  function obMarkSent(id) {
    var e = obEntry(id);
    if (!e || e.status === 'SENT') return;
    if (e.orphan && !practiceState.active) {
      /* Survivor from a cleared shift: obligation met, customer-bearing text
         goes away immediately - no long-term sent archive. */
      var list = obList();
      var i = list.indexOf(e);
      if (i > -1) list.splice(i, 1);
      obSave();
      return;
    }
    e.status = 'SENT';
    e.sentAt = Date.now();
    if (e.type === 'COMPLETE' && e.stopId) {
      var st = getStop(e.stopId);
      if (st) { st.flow.completeMessageSentAt = e.sentAt; saveShift(); }
    }
    obSave();
  }
  /* Share then ask the unmistakable question. The app never assumes a share
     sheet equals delivery. */
  function obShare(id) {
    var e = obEntry(id);
    if (!e) return;
    shareText(e.text);
    openModal({
      title: 'DID THIS MESSAGE SEND?',
      bodyHtml: '<div class="msg">' + esc(e.text) + '</div>' +
        '<p class="small muted">Only answer YES if you watched it actually send in Messages.</p>',
      confirmLabel: 'YES — MARK SENT',
      cancelLabel: 'NO / KEEP PENDING',
      onConfirm: function () { obMarkSent(id); closeModal(); render(); },
      onCancel: function () { closeModal(); render(); }
    });
  }
  function obBadgeRefresh() {
    var b = el('outboxBadge');
    var n = obPending().length;
    if (b) { b.textContent = n; b.hidden = n === 0; }
    /* 5.0G: the envelope itself hides when the Outbox is empty. A permanent
       icon that is almost always empty teaches drivers to ignore it, which is
       exactly the wrong lesson for the one control that means "you still owe
       the Operator a message". */
    var btn = el('outboxBtn');
    if (btn) btn.hidden = n === 0;
  }

  function timingLogText() {
    var list = readJSON(TIMING_KEY, []);
    if (!Array.isArray(list) || !list.length) return 'No timing records yet.';
    var lines = ['HSF DELIVERY TIMING LOG (' + list.length + ' stops, no customer data)'];
    list.forEach(function (t) {
      var d = new Date(t.at);
      lines.push([
        d.getMonth() + 1 + '/' + d.getDate(),
        t.driver,
        t.pkg + (t.originalPkg ? ' (was ' + t.originalPkg + ')' : ''),
        t.service,
        t.present ? 'present' : 'absent',
        (t.minutes === null ? '?' : t.minutes) + ' min',
        t.pieces + ' pc',
        t.loadEntries + ' loads',
        t.payment,
        t.flags
      ].join(' | '));
    });
    return lines.join('\n');
  }

  /* 5.0C: report a real driver action to the shared backend. Local-first and
     completely optional — with no pairing, no signal, or no backend this is a
     no-op and the delivery workflow is unaffected. Practice never reports. */
  /* THE DAY IS OVER, SO SHARING IS OVER (5.0H.50, Part 27).

     Called from every path that declares the route finished. The server also
     closes an idle session by itself, but a fail-safe is not a design: when the
     driver says they are done, the phone stops reporting there and then. */
  function endLocationSharing(reason) {
    try {
      if (window.HSF && HSF.shared && HSF.shared.stopLocationSharing) {
        HSF.shared.stopLocationSharing(reason || 'ROUTE_COMPLETE');
      }
    } catch (e) { /* the route still ends */ }
  }

  /* Returns what actually happened, so a caller that is about to tell a driver
     his delivery is recorded can check first. `durable` true means the event is
     on this phone and will replay; `skipped` means there was nowhere to report
     to, which is neither.

     This still catches everything: nothing here may ever let reporting break a
     delivery, and that has not changed. What HAS changed is that it no longer
     pretends. A swallowed failure used to be indistinguishable from success,
     and the caller went on to tell the driver his work was safe. */
  function sharedMirror(type, stop, payload, opts) {
    try {
      if (practiceState.active) return { skipped: 'PRACTICE', durable: false };
      /* Preview is a sandbox. No event, no checkpoint, no revenue, no capacity
         observation — nothing that could be mistaken later for real work. */
      if (previewMode()) return { skipped: 'PREVIEW', durable: false };
      if (window.HSF && HSF.shared && HSF.shared.mirror) {
        return HSF.shared.mirror(type, stop, payload, opts || {}) ||
               { durable: false, error: 'no result' };
      }
      return { skipped: 'NO_SHARED', durable: false };
    } catch (e) {
      return { durable: false, error: String((e && e.message) || e) };
    }
  }

  /* A MILESTONE IS "RECORDED" ONLY WHEN SOMETHING DURABLE SAYS SO (5.0H.62).

     THE CLIFF THIS REMOVES. 5.0H.61 made DELIVERED and PAYMENT leave the phone
     the moment they became true, which was the right fix for the last-tap
     problem. It left a smaller one behind, in the order of operations:

       1. set flow.deliveredRecordedAt
       2. saveShift()
       3. sharedMirror('DELIVERED', ...)   <- and this swallowed every failure

     `localStorage.setItem` throws on quota and in private-mode-like states, and
     the queue's own `save()` let that throw escape into a caller that caught
     it. So a phone that could not write produced a stop whose flag said the
     delivery was recorded, whose idempotency guard then refused to try again,
     and for which no replayable event existed anywhere. The UI was confident
     and the fact was gone — which is worse than the bug it replaced, because
     the driver has been told he is finished.

     So the order is now inverted: WRITE FIRST, VERIFY, THEN BELIEVE.

     A STABLE EVENT ID makes that safe. `stop:TYPE` is deterministic, so a
     repair after a crash re-queues the identical id and the server's dedupe
     absorbs it — one delivery, one event, however many times this runs. */
  function milestoneEventId(stop, type) {
    return 'ms-' + type + '-' + String((stop && stop.sharedStopId) || (stop && stop.id) || '?');
  }

  /* True when the phone genuinely holds the event. A stop that has nowhere to
     report to — a hand-added stop, an unpaired phone, Practice — is not a
     failure: there is no server fact to lose, and the local shift IS the
     record. Those are `skipped`, and they are allowed to proceed. */
  function mirroredDurably(res) {
    if (!res) return false;
    if (res.skipped) return true;
    return !!res.durable;
  }

  /* THE LOUD, SIMPLE FAILURE. Not a toast, not a line in Settings. A driver
     standing at a customer needs to know that this phone did not keep his work
     and that moving on will lose it. */
  var saveFailureShown = false;
  function couldNotSaveProgress(what, retry) {
    if (saveFailureShown) return;
    saveFailureShown = true;
    openModal({
      title: 'THIS PHONE COULD NOT SAVE YOUR PROGRESS',
      bodyHtml:
        '<p><strong>DO NOT MOVE ON YET.</strong> HSF tried to record ' +
          esc(what) + ' on this phone and the write did not stick.</p>' +
        '<p>Nothing has been lost that you can see — but if you carry on to the ' +
          'next customer, this one will not be recorded anywhere.</p>' +
        '<p class="small muted">The usual cause is the phone being out of space. ' +
          'Closing some other apps or freeing storage and trying again normally ' +
          'fixes it.</p>',
      confirmLabel: 'TRY AGAIN',
      cancelLabel: 'Call the operator',
      onConfirm: function () {
        saveFailureShown = false;
        closeModal();
        if (typeof retry === 'function') retry();
      },
      onCancel: function () {
        saveFailureShown = false;
        closeModal();
        go('resources');
      }
    });
  }

  /* THE DELIVERED MILESTONE (5.0H.61).

     WHAT WENT WRONG. Every business fact about a stop — that the wood was
     delivered, how it was paid for, that the stop was finished — left the phone
     in one burst, from one tap: FINISH STOP. On 5 September a driver reached
     both customers, followed the route exactly, and never tapped it. $885 of
     work recorded nothing at all. Not "recorded late" — nothing. The server
     could not even say whether the wood had been delivered, because the app had
     never had a way to say so on its own.

     `/api/driver/events` has accepted a DELIVERED event since the beginning.
     The Driver app never sent one. That is the whole defect.

     WHEN THIS IS TRUE, AND NOT A MOMENT BEFORE. `checks.delivered` alone is a
     tap; it is not a delivery. The truthful moment is when the driver has
     confirmed delivery AND the count actually satisfies what was ordered —
     which is exactly the gate the CONTINUE button already applies. So this
     fires on the same condition the product already treats as "the wood is
     there", and never merely because a checkbox was touched.

     It does not infer payment. It does not complete the stop. It records the
     one fact it knows. */
  function maybeRecordDelivered(s) {
    if (!s || !s.flow) return;
    var truthful = !!s.flow.checks.delivered && countSatisfied(s) &&
      (s.pkg !== 'CUSTOM' || s.flow.customFinal);
    if (!truthful) return;
    /* Idempotent on the phone as well as the server: one delivery, one event,
       however many times the driver toggles the box or re-enters the step. */
    if (s.flow.deliveredRecordedAt) return;

    /* WRITE FIRST, VERIFY, THEN BELIEVE. See `mirroredDurably` above for why
       the obvious order was wrong. `at` is stamped before the write so the
       event and the flag carry the same instant. */
    var at = Date.now();
    var res = sharedMirror('DELIVERED', s, {
      pieces: stopTotalPieces(s),
      pkg: pkgLabel(s),
      service: s.service,
      /* LD-6: the server prices the count with the service recorded here. */
      at_door_dump: !!s.atDoorDump,
      custom_pieces: s.pkg === 'CUSTOM' ? stopTotalPieces(s) : null,
      /* What ended the fill (0082): SPACE_FULL is the driver's judgement, never a customer's
         approval; CUSTOMER_SAID_STOP is the customer. */
      count_basis: s.pkg === 'CUSTOM' ? (s.flow.finalBy || null) : null,
      /* Facts known at this moment only. Payment is not one of them. */
      counted_loads: (s.flow.loads || []).length,
      at: new Date(at).toISOString()
    }, { eventId: milestoneEventId(s, 'DELIVERED') });

    if (!mirroredDurably(res)) {
      couldNotSaveProgress('this delivery', function () { maybeRecordDelivered(s); });
      return;                      // the flag stays unset, so this WILL retry
    }
    s.flow.deliveredRecordedAt = at;
    saveShift();
    sharedCheckpoint('COUNT', s);
  }

  /* THE PAYMENT MILESTONE (5.0H.61). See `maybeRecordDelivered` for why these
     exist at all: one missed final tap used to take every business fact with it.

     Idempotent per stop. A driver who goes BACK and changes the method sends a
     correction rather than a second payment — the server keys on the stop, and
     `paymentCorrection` below is the only path that revises it. */
  function paymentMilestonePayload(s) {
    return {
      method: s.result.payMethod || 'UNPAID',
      verified_amount_cents: String(s.result.amountCollected || '').trim() === ''
        ? null : toCents(parseMoney(s.result.amountCollected)),
      tip_cents: String(s.result.tipAmount || '').trim() === ''
        ? 0 : toCents(parseMoney(s.result.tipAmount)),
      due_cents: stopDueCents(s),
      custom_pieces: s.pkg === 'CUSTOM' ? stopTotalPieces(s) : null,
      /* THE SERVICE THIS STOP ENDED UP WITH (LD-6). The server judges the
         collection against the count priced with it; without it, a stop changed
         from DUMPED to STACKED at the door was judged against the discount. */
      service: s.service,
      at_door_dump: !!s.atDoorDump
    };
  }

  function recordPaymentMilestone(s) {
    if (!s || !s.result || !s.result.payMethod || serverOnlyDone(s)) return;
    if (s.flow.paymentRecordedAt) { paymentCorrection(s); return; }
    var at = Date.now();
    var payload = paymentMilestonePayload(s);
    var res = sharedMirror('PAYMENT', s, payload,
      { eventId: milestoneEventId(s, 'PAYMENT') });
    if (!mirroredDurably(res)) {
      couldNotSaveProgress('this payment', function () { recordPaymentMilestone(s); });
      return;
    }
    s.flow.paymentRecordedAt = at;
    s.flow.paymentRecordedAs = JSON.stringify(payload);
    saveShift();
    sharedCheckpoint('PAYMENT', s);
  }

  /* A LATER CHANGE IS A CORRECTION, NOT A SECOND PAYMENT. Only sent when the
     facts actually differ, so walking back and forth through the wizard cannot
     manufacture money movement. */
  function paymentCorrection(s) {
    if (serverOnlyDone(s)) return;
    var now = JSON.stringify(paymentMilestonePayload(s));
    if (now === s.flow.paymentRecordedAs) return;
    /* A CORRECTION IS A NEW EVENT, not a re-send of the milestone: it carries a
       different id keyed on the revised facts, so the server sees a revision
       rather than absorbing it as a duplicate of the original. */
    var res = sharedMirror('PAYMENT', s, paymentMilestonePayload(s),
      { eventId: milestoneEventId(s, 'PAYMENT') + '-c' + fnvish(now) });
    if (!mirroredDurably(res)) {
      couldNotSaveProgress('this payment change', function () { paymentCorrection(s); });
      return;
    }
    s.flow.paymentRecordedAs = now;
    saveShift();
    sharedCheckpoint('PAYMENT', s);
  }

  /* A short stable digest of a payload, so a correction's id is deterministic:
     the same revised facts produce the same id and cannot be double-counted. */
  function fnvish(str) {
    /* The FNV-1a 32-bit offset basis, written in hex — which is both its
       canonical form and, usefully, not ten digits in a row. Written in decimal
       the PII scan in `text-the-customer` reads it as a phone number, and that
       test is doing exactly what it should: a customer's number must never be
       in the shipped app. Changing the constant's notation is the right fix;
       loosening a privacy check to accommodate a hash seed is not. */
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(16);
  }

  /* PUT BACK WHAT THIS PHONE THINKS IT ALREADY SENT (5.0H.62).
   *
   * Two ways a milestone flag and the durable event can come apart, and this
   * handles both:
   *
   *   The event was queued and the shift write that follows it failed. The
   *   event replays; the flag is missing; on the next confirmation the
   *   milestone runs again with the SAME deterministic id and the server
   *   absorbs it. Nothing to do here.
   *
   *   The flag was written and the event is gone — a queue that could not be
   *   parsed and was quarantined, a storage wipe, a force-quit between the two
   *   writes on an older build. The phone believes the delivery is recorded,
   *   the idempotency guard will never try again, and no event exists anywhere.
   *   THAT is what this repairs.
   *
   * A repair is cheap and safe precisely because the ids are deterministic: if
   * the server already has the event, the re-queued copy is absorbed. */
  function repairMilestones() {
    if (practiceState.active || previewMode()) return;
    if (!(window.HSF && HSF.shared && HSF.shared.queuePending)) return;
    /* Anything already in flight, already refused, or already acknowledged is
       accounted for. Only a milestone that is in NONE of those is orphaned. */
    var queued = {};
    try {
      (HSF.shared.queuePending() || []).forEach(function (e) { queued[e.event_id] = true; });
      (HSF.shared.queueDead() || []).forEach(function (e) { queued[e.event_id] = true; });
      if (HSF.shared.queueAcked) {
        (HSF.shared.queueAcked() || []).forEach(function (id) { queued[id] = true; });
      }
    } catch (e) { return; }

    var repaired = 0;
    (shift.stops || []).forEach(function (s) {
      if (!s || !s.flow || !s.sharedStopId) return;
      /* A stop the server has already acknowledged as COMPLETE needs nothing:
         the acknowledged copy is meant to leave the queue. */
      if (s.status === 'COMPLETE') return;

      if (s.flow.deliveredRecordedAt) {
        var did = milestoneEventId(s, 'DELIVERED');
        if (!queued[did]) {
          var r = sharedMirror('DELIVERED', s, {
            pieces: stopTotalPieces(s), pkg: pkgLabel(s), service: s.service,
            at_door_dump: !!s.atDoorDump,
            custom_pieces: s.pkg === 'CUSTOM' ? stopTotalPieces(s) : null,
            count_basis: s.pkg === 'CUSTOM' ? (s.flow.finalBy || null) : null,
            counted_loads: (s.flow.loads || []).length,
            at: new Date(s.flow.deliveredRecordedAt).toISOString()
          }, { eventId: did });
          if (mirroredDurably(r)) repaired++;
        }
      }
      if (s.flow.paymentRecordedAt && s.result && s.result.payMethod) {
        var pid = milestoneEventId(s, 'PAYMENT');
        if (!queued[pid]) {
          var p = sharedMirror('PAYMENT', s, paymentMilestonePayload(s), { eventId: pid });
          if (mirroredDurably(p)) repaired++;
        }
      }
    });
    if (repaired) {
      bootInfo.milestonesRepaired = repaired;
      toast(repaired + ' recorded ' + (repaired === 1 ? 'fact was' : 'facts were') +
            ' put back in the queue to send');
    }

    /* AND IF THE QUEUE ITSELF WAS FOUND DAMAGED, SAY SO ONCE. */
    try {
      var corrupt = HSF.shared.queueCorruption && HSF.shared.queueCorruption();
      if (corrupt) {
        bootInfo.queueCorruption = corrupt;
        couldNotSaveProgress('work this phone had already saved (its queue was damaged and has been set aside)',
          function () { try { repairMilestones(); } catch (e) {} });
      }
    } catch (e) { /* the repair above is the important half */ }
  }

  /* Refreshed after pairing, after a route arrives, after a service-worker
     change, on an online foreground launch, and after a repair — the moments
     the answer can have changed. Never in Practice or Preview: a sandbox must
     not tell the Operator anything about a real phone. */
  var lastReadinessAt = 0;
  function reportPhoneReady(why) {
    try {
      if (practiceState.active || previewMode()) return;
      if (!(window.HSF && HSF.shared && HSF.shared.reportReadiness)) return;
      /* One report a minute is plenty; a controller change and a foreground
         launch often arrive together. */
      var now = Date.now();
      if (why !== 'route' && now - lastReadinessAt < 60000) return;
      lastReadinessAt = now;
      HSF.shared.reportReadiness({ date: settings.deliveryDate || undefined })
        .then(function (r) {
          if (r) { readinessState = r; renderIfIdleSafe(); }
        })
        .catch(function () { /* a phone that cannot report can still deliver */ });
    } catch (e) { /* never block anything */ }
  }
  var readinessState = null;
  function renderIfIdleSafe() {
    try { if (window.HSFApp && window.HSFApp.renderIfIdle) window.HSFApp.renderIfIdle(); }
    catch (e) { /* fine */ }
  }

  /* A load timing, reported the same guarded way every other event is: never in
     practice, never in preview, and never allowed to break a delivery. */
  function sharedLoadEvent(loadIndex, event, note, je, count, miss) {
    try {
      if (practiceState.active) return;
      if (previewMode()) return;
      var routeId = (shift.sharedRoute && (shift.sharedRoute.route_id || shift.sharedRoute.routeId)) || '';
      if (!routeId) return;                 // a hand-entered day has no server route
      if (window.HSF && HSF.shared && HSF.shared.recordLoad) {
        HSF.shared.recordLoad({ routeId: routeId, loadIndex: loadIndex,
          event: event, note: note || '',
          /* Only EXTRA_WOOD_ABOARD carries a size the server cannot derive. */
          je: je === undefined ? null : je,
          /* Only LOAD_COUNTED carries the barn count and its two times (5.0H.81F). */
          counted: count ? count.counted : null,
          countStartedAt: count ? count.startedAt : null,
          countCompletedAt: count ? count.completedAt : null,
          /* TRUCK IS FULL (P2R): whose wood is still at the barn, and why. The
             server does the arithmetic — the driver never works in Juniors. */
          leftBehind: miss ? miss.leftBehind : null,
          cause: miss ? miss.cause : null });
      }
    } catch (e) { /* never let reporting break a load */ }
  }

  /* The half-typed load count. Kept in the shift so it survives a reload the
     same way an added load does. */
  function loadDraft(key) {
    return (shift.loadDrafts && shift.loadDrafts[key]) || '';
  }
  function setLoadDraft(key, value) {
    if (!shift.loadDrafts) shift.loadDrafts = {};
    if (value === '' || value === null || value === undefined) delete shift.loadDrafts[key];
    else shift.loadDrafts[key] = String(value);
    saveShift();
  }

  /* The full name HSF knows for whoever this phone is paired to. Never
     invented: if the roster only has a first name, that is what shows, and
     completing it is the Operator's job. */
  function driverDisplayName() {
    try {
      if (window.HSF && HSF.shared && HSF.shared.status) {
        var st = HSF.shared.status();
        if (st && st.driver && st.driver.name) return st.driver.name;
      }
    } catch (e) { /* fall through to the local setting */ }
    return canonicalDriverName();
  }

  /* PREVIEW: Harlan or Bray clicking through the app without becoming a driver.
     Entered by URL (?preview=1) from the Operator app and remembered for the
     session, so a reload does not drop them back into a real-looking app. */
  function previewMode() {
    try {
      if (location.search.indexOf('preview=1') !== -1) {
        sessionStorage.setItem(PREVIEW_KEY, '1');
        return true;
      }
      return sessionStorage.getItem(PREVIEW_KEY) === '1';
    } catch (e) { return false; }
  }
  function exitPreview() {
    try { sessionStorage.removeItem(PREVIEW_KEY); } catch (e) {}
    location.replace(location.pathname + '#/home');
    location.reload();
  }

  function saveShift() {
    if (practiceState.active) { practiceState.shift = shift; savePractice(); return; }
    /* The phone's own record of when its progress last changed. This is what
       decides LOCAL NEWER vs SERVER NEWER during recovery, so it is stamped in
       exactly one place: here, where every save goes through. */
    shift.lastProgressAt = new Date().toISOString();
    writeJSON(SHIFT_KEY, shift);
  }

  /* 5.0D — back the current progress up to the server. Local save has already
     happened by the time this runs; this is the recovery layer and is coalesced
     and debounced inside the shared module. Practice never checkpoints. */
  function sharedCheckpoint(type, stop, extra) {
    try {
      if (practiceState.active) return;
      if (previewMode()) return;
      if (!(window.HSF && HSF.shared && HSF.shared.checkpoint)) return;
      var s = stop || nextPendingStop();
      var state = {};
      if (s) {
        state.step = s.flow && s.flow.step;
        state.branch = s.flow ? (s.flow.present === null ? '' : (s.flow.present ? 'PRESENT' : 'ABSENT')) : '';
        state.parked = !!(s.flow && s.flow.parked);
        state.present = s.flow ? s.flow.present : null;
        state.eta = s.plannedEta || '';
        state.eta_sent = !!(s.flow && s.flow.etaTextSent);
        state.pieces_total = stopTotalPieces(s);
        /* Counts live on the flow, per section — not on the stop. Reading the
           wrong field here would have backed up an empty count while claiming
           the count was safe, which is worse than not backing it up at all. */
        state.loads = JSON.parse(JSON.stringify(s.flow.loads || []));
        state.adjustments = JSON.parse(JSON.stringify(s.flow.adj || []));
        state.package = s.pkg || '';
        state.service = s.service || '';
        state.amount_due_cents = null;
        state.payment_method = (s.result && s.result.payMethod) || '';
        state.review_result = (s.result && s.result.reviewOutcome) || '';
        state.photo_status = !!(s.flow && s.flow.photoSent);
        state.issue = (s.result && s.result.issue) || '';
        state.completed = s.status === 'COMPLETE';
      }
      HSF.shared.checkpoint(type || 'STEP', {
        stop: s,
        completed: !!(s && s.status === 'COMPLETE'),
        state: Object.assign(state, extra || {})
      });
    } catch (e) { /* recovery backup must never break a delivery */ }
  }

  /* =============================================================
     Stop model
     ============================================================= */

  function newFlow() {
    return {
      step: 'navigate',
      parked: false,
      deliveredRecordedAt: null,   /* 5.0H.61 — the DELIVERED milestone, once */
      paymentRecordedAt: null,     /* 5.0H.61 — the PAYMENT milestone, once */
      cardReviewed: false,
      enoughWood: false,
      prearrivalSent: false,
      mapsArrival: '',       // arrival time read from Maps/Waze while parked
      etaTextSent: false,
      startedDriving: false,
      calledCustomer: false,
      prearrivalText: null,

      present: null,
      arrivedAt: null,             // when the driver left the pre-arrival step
      serviceStartedAt: null,      // parked-safely confirm: the service clock starts
      deliveryWorkEndedAt: null,   // pulled away and parked
      completeMessageCreatedAt: null,
      completeMessageSentAt: null,
      serviceEndedAt: null,        // stop finished (COMPLETE sent or pending + ETA)

      checks: {},
      loads: {},           // section index -> [load counts, one per wheelbarrow]
      adj: {},             // section index -> quick +/- corrections total
      counts: {},          // legacy (v1/v2) section totals; migrated into loads
      visual: {},          // section index -> 'MATCHES' | 'MORE' | 'LESS' | 'RECHECK'
      serviceChanged: '',  // '', 'TO_DUMPED', 'TO_STACKED' (legacy; v3 uses change)

      expectedAbsence: null,
      absentStage: 'ask',
      infoSufficient: null,
      knocked: false,
      calledOnce: false,
      waitStartedAt: null,
      waitDone: false,
      absentTextSent: false,
      absentText: null,
      videoChecks: {},
      videoSent: false,
      photoSent: false,      // completion photo confirmed sent to the Operator
      customFinal: false,    // customer said STOP / space filled: exact total revealed
      finalBy: '',           // CUSTOMER_SAID_STOP | SPACE_FULL — who/what ended the fill (0082)
      spaceFullAsk: false,   // SPACE FULL tapped, actual count not confirmed yet

      pulledAway: false,
      thankYouSent: false,
      thankYouText: null,
      reviewLinkSent: false
    };
  }

  function newResult() {
    return {
      payMethod: '',
      amountCollected: '',
      payerName: '',
      tipAmount: '',       // personal driver tip - NOT HSF revenue, excluded from all totals
      reviewDetail: '',    // SCANNED | NEEDS_LINK | NO_COMMIT
      conversationTopic: '',
      zelleNameConfirmed: false,
      reviewOutcome: '',   // ASKED | ALREADY REVIEWED | NOT ASKED
      reviewAgreed: false,
      issue: '',
      completedAt: null
    };
  }

  /* v4.6: operationally essential fields start UNKNOWN — nothing silently
     preselects a package, service, or expected-home answer. SAVE STOP is
     gated until the driver explicitly sets them. */
  /* ---------------------------------------------------------------------
     5.0C bridge for driver-shared.mjs. Deliberately tiny and explicit: the
     shared-data module may read the shift, replace unstarted stops, and ask
     for a re-render. It never reaches into anything else.
     --------------------------------------------------------------------- */
  window.HSFApp = {
    getShift: function () { return shift; },
    /* Read by the shared layer when it opens a location-sharing session: the
       route being worked, and whether this is a practice run whose evidence
       must never reach the business model. */
    routeShape: function () { return routeShape(); },
    /* Used only by the tutorial browser suite, to drive the REAL launch adapter
       rather than a copy of it. It cannot reach a production stop: it reads the
       current practice shift and nothing else. */
    lastSmsUrl: function () { return lastSmsUrl; },
    clearSmsForTest: function () { lastSmsUrl = null; },
    textCustomerForTest: function () {
      if (!practiceState.active) return { opened: false, refused: 'NOT_PRACTICE' };
      var s = (shift.stops || [])[0];
      if (!s) return { opened: false, refused: 'NO_STOP' };
      return textCustomer(s.phone, 'Tutorial message for ' + (s.name || 'the customer'));
    },
    /* Used only by the synthetic visual pack, to photograph the late-closeout
       card without standing up a real past route. Sets the list the screen
       reads; it cannot record anything, because recording goes to the server. */
    setUnresolvedForTest: function (list) {
      unresolvedDays = { checked: true, list: list || [] };
    },
    isPracticeMode: function () { return !!practiceState.active; },
    /* Read by the shared layer when it builds the readiness receipt: did this driver tick what he
       brings for that date (night-before ticks for the date, or a finished setup)? */
    gearConfirmed: function (date) { return gearConfirmedFor(date); },
    newStop: function () { return newStop(); },
    replaceStops: function (stops, sharedRoute) {
      shift.stops = stops;
      if (sharedRoute) shift.sharedRoute = sharedRoute;
      saveShift();
      /* A start from before this route's day is not a start of it (livefix-3-store-4). */
      retireStaleStart();
    },
    render: function () { render(); },
    /* Re-render only when the driver is not mid-typing, so a background sync
       can never yank a field out from under them. */
    renderIfIdle: function () {
      var a = document.activeElement;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT')) return;
      if (el('modalBackdrop') && !el('modalBackdrop').hidden) return;
      render();
    },
    toast: function (m) { toast(m); },
    stopById: function (id) { return getStop(id); },
    /* 5.0H.18: the shared layer applies a server-confirmed correction to the
       active stop and then has to PERSIST it. Without this the corrected lines
       lived only in memory, so a refresh read the pre-correction shift back out
       of localStorage and the driver watched two Juniors revert. */
    saveShift: function () { saveShift(); },

    /* 5.0D recovery: lay a server checkpoint back onto a stop that came from
       the server. Only fields the driver actually produced are restored, and a
       value that is missing from the checkpoint leaves the local field alone —
       recovery must never invent a count, a payment, or a review. */
    restoreProgress: function (stop, st) {
      if (!stop || !st) return false;
      var f = stop.flow || (stop.flow = newFlow());
      var r = stop.result || (stop.result = newResult());

      if (st.step) f.step = st.step;
      if (st.parked !== undefined) f.parked = !!st.parked;
      if (st.present !== undefined && st.present !== null) f.present = st.present;
      if (st.eta_sent !== undefined) f.etaTextSent = !!st.eta_sent;
      if (st.photo_status !== undefined) f.photoSent = !!st.photo_status;
      if (st.eta) stop.plannedEta = st.eta;

      /* The count is the thing this whole layer exists to protect. */
      if (Array.isArray(st.loads)) f.loads = JSON.parse(JSON.stringify(st.loads));
      if (Array.isArray(st.adjustments)) f.adj = JSON.parse(JSON.stringify(st.adjustments));

      if (st.package) stop.pkg = st.package;
      if (st.service) stop.service = st.service;
      if (st.payment_method) r.payMethod = st.payment_method;
      if (st.review_result) r.reviewOutcome = st.review_result;
      if (st.issue) r.issue = st.issue;

      /* A stop the server has marked complete stays pending locally until the
         driver's own closeout runs — status is never restored from a backup. */
      saveShift();
      return true;
    }
  };

  function newStop() {
    return {
      id: uid(),
      name: '', title: '', phone: '', address: '',
      pkg: '',
      customDesc: '',
      amountDue: '',
      /* 5.0H.79 — frozen server decisions, never re-derived on the phone. */
      paymentObligation: '',
      workKind: '',
      /* LD-1 — the non-wood parts of the server's price for a counted custom
         stop: an accepted long-distance fee, and whether it is a make-good. */
      surchargeCents: 0,
      complimentary: false,
      /* FILL MY SPACE (0082): the target is the customer's space; a CUSTOM count is an estimate. */
      fillMySpace: false,
      std: {
        rev: (typeof settings === 'object' && settings && settings.pkgRev) || 1,
        packages: JSON.parse(JSON.stringify((typeof settings === 'object' && settings && settings.packages) || SOP.PACKAGE_DEFAULTS))
      },
      stdDriftAck: false,
      payMethodKnown: '',
      reviewStatus: '',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
      expectedHome: '',
      placement: '',
      service: '',
      windowPart: '',
      timeCommit: '',
      notes: '',
      plannedEta: '',
      status: 'PENDING',      // PENDING | COMPLETE | SKIPPED | CANCELED
      atDoorDump: false,      // service changed to DUMPED at the door: no discount
      canceledAfterUnload: false,
      bvDismissed: false,     // driver chose KEEP CUSTOM on the Better Value prompt
      reopened: false,        // completed stop currently being edited
      corrected: false,       // a CORRECTION was generated for this stop
      serverDone: false,      // the server says this stop is COMPLETE (set by the route seed)
      serverPay: null,        // the payment HSF recorded for it, if the route carried one: {method, cents}
      timingRecorded: false,
      /* WHICH TRUCKLOAD THIS CUSTOMER IS ON (5.0H.18, Gate 4).

         Set by the server at approval from the driver's own evidenced capacity
         and never computed here — a phone that banded its own loads would be
         guessing at how much fits. A manually-added stop stays on load 1,
         which is the truthful answer for a day nobody planned. */
      loadIndex: 1,
      loadJe: null,           // this stop's share of the truck, in Juniors
      orig: null,             // immutable snapshot of the original completion
      change: null,           // order-change state (see newChange)
      flow: newFlow(),
      result: newResult()
    };
  }

  function newChange() {
    return {
      status: 'DRAFT',     // DRAFT | RECORDED
      type: '',            // UPGRADE | DOWNSIZE | CANCEL | CUSTOM | SERVICE
      cancelStage: '',     // '' | BEFORE | AFTER
      newPkg: '',
      newService: '',
      newAmount: '',       // display string, '' = recalculated/none
      original: null       // { pkg, customDesc, amountDue, service } snapshot
    };
  }

  function normalizeStop(s) {
    var d = newStop();
    Object.keys(d).forEach(function (k) { if (s[k] === undefined) s[k] = d[k]; });
    var f = newFlow();
    if (!s.flow || typeof s.flow !== 'object') s.flow = f;
    else Object.keys(f).forEach(function (k) { if (s.flow[k] === undefined) s.flow[k] = f[k]; });
    var r = newResult();
    if (!s.result || typeof s.result !== 'object') s.result = r;
    else Object.keys(r).forEach(function (k) { if (s.result[k] === undefined) s.result[k] = r[k]; });
    /* v2 -> v3 migration: a plain per-section count becomes one recorded load. */
    Object.keys(s.flow.counts || {}).forEach(function (sec) {
      var n = parseInt(s.flow.counts[sec], 10) || 0;
      if (n > 0 && !(s.flow.loads[sec] && s.flow.loads[sec].length)) s.flow.loads[sec] = [n];
    });
    s.flow.counts = {};
    /* v3 -> v4 migration: coarse steps become wizard steps. */
    var st = s.flow.step;
    if (st === 'prearrival') s.flow.step = s.flow.parked ? 'card' : 'navigate';
    /* v4.2 -> v4.4: unparked stops start at the new NAVIGATE/ETA step. */
    if (s.flow.step === 'parked' && !s.flow.parked) s.flow.step = 'navigate';
    else if (st === 'present') s.flow.step = 'presentQ';
    else if (st === 'work') s.flow.step = (s.flow.present === false) ? 'absent' : 'placement';
    else if (st === 'wrap') s.flow.step = s.flow.pulledAway ? 'complete' : 'pullaway';
    if (!s.flow.serviceStartedAt && s.flow.arrivedAt) s.flow.serviceStartedAt = s.flow.arrivedAt;
    return s;
  }

  function sumLoads(arr, adj) {
    var t = adj || 0;
    (arr || []).forEach(function (n) { t += n; });
    return Math.max(0, t);
  }

  function stopSectionTotal(s, sec) {
    return sumLoads(s.flow.loads[sec], s.flow.adj[sec] || 0);
  }

  function stopTotalPieces(s) {
    var t = 0;
    for (var i = 0; i < sectionCount(s); i++) t += stopSectionTotal(s, i);
    return t;
  }

  function stopLoadEntryCount(s) {
    var n = 0;
    for (var i = 0; i < sectionCount(s); i++) n += (s.flow.loads[i] || []).length;
    return n;
  }

  function getStop(id) {
    for (var i = 0; i < shift.stops.length; i++) if (shift.stops[i].id === id) return shift.stops[i];
    return null;
  }
  function stopIndex(id) {
    for (var i = 0; i < shift.stops.length; i++) if (shift.stops[i].id === id) return i;
    return -1;
  }
  function nextPendingStop() {
    for (var i = 0; i < shift.stops.length; i++) if (shift.stops[i].status === 'PENDING') return shift.stops[i];
    return null;
  }

  /* ---- THE DAY'S TRUCKLOADS (5.0H.18, Gate 4) --------------------------------

     A Saturday is a truck being filled, emptied over a few driveways, driven
     back to the barn, and filled again. The Operator's planner has always known
     that; before this pass approval discarded it and the phone showed a flat
     list of customers with the barn trip in the middle existing only in
     somebody's memory.

     Every number below is READ. The band came from the server at approval,
     computed from the capacity the driver themselves recorded. Nothing here
     divides a day into loads — a phone that decided how much fits in a truck
     would be guessing, and the guess would be discovered at customer five with
     an empty bed. */

  function routeShape() {
    return (shift.sharedRoute && typeof shift.sharedRoute === 'object')
      ? shift.sharedRoute : {};
  }

  /* ---- WORKING IS DECIDED ON THE ROUTE'S OWN DAY (livefix-3-store-4, Driver 4.20.14 / v80) ----------------

     Tobin, Thursday 2026-10-15, 9:18 PM: Home said "0 of 2 stops" and GO TO MIKE DALLINGHAM for a one-customer route
     that was for FRIDAY. The phone had a start from Thursday evening, made while it held no route at all, and
     a start is a local flag that nothing ever took back. A start tapped before the route's own business day
     is not a start of that route: it is retired when a route is on the phone (unless HSF has a departure for
     the route), and a route for a later day shows what to prepare, never what to start.

     Business days are Georgia's (HSFBusinessDate), never a UTC slice: after 8 PM Eastern UTC is already
     tomorrow, which is exactly when a driver looks at tomorrow's route. */
  var ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
  function bizToday() {
    try { return HSFBusinessDate.today(); } catch (e) { return ''; }
  }
  function bizDayOf(ms) {
    try { return ms ? HSFBusinessDate.today(ms) : ''; } catch (e) { return ''; }
  }
  function heldRouteDate() {
    var r = routeShape();
    var d = String(r.routeDate || r.route_date || '');
    return (r.routeId || r.route_id) && ISO_DAY.test(d) ? d : '';
  }
  /* THE NIGHT-BEFORE WINDOW. A real route reaches a phone at most a week or so before its day (the Operator
     approves this Saturday's day). A route dated further out than this is not a working day this phone is
     preparing for, and the release gate's fixture Saturdays (emptyDays, decades ahead) are walked as "today";
     both keep the old behaviour. Inside the window the rules below hold. */
  var NIGHT_BEFORE_WINDOW_DAYS = 14;
  function daysBetween(a, b) {
    var ta = Date.parse(String(a) + 'T12:00:00Z'), tb = Date.parse(String(b) + 'T12:00:00Z');
    return isFinite(ta) && isFinite(tb) ? Math.round((tb - ta) / 86400000) : null;
  }
  /* The route on this phone is for a later business day than today (and inside the window). */
  function routeDayAhead() {
    if (practiceState.active) return false;
    var d = heldRouteDate(), t = bizToday();
    if (!d || !ISO_DAY.test(t) || !(d > t)) return false;
    var n = daysBetween(t, d);
    return n !== null && n <= NIGHT_BEFORE_WINDOW_DAYS;
  }
  function shiftStartDay(sh) {
    sh = sh || shift;
    if (sh.startedDay && ISO_DAY.test(String(sh.startedDay))) return String(sh.startedDay);
    return bizDayOf(sh.startedAt);
  }
  function staleStart() {
    if (practiceState.active || !shift.startedAt) return false;
    var rd = heldRouteDate();
    if (!rd) return false;
    var sd = shiftStartDay(shift);
    if (!sd || !(sd < rd)) return false;
    var gap = daysBetween(sd, rd);
    if (gap === null || gap > NIGHT_BEFORE_WINDOW_DAYS) return false;
    var dep = false;
    try {
      dep = !!(window.HSF && HSF.shared && HSF.shared.departureFor &&
        HSF.shared.departureFor(sharedRouteId(), rd).recorded);
    } catch (e) { dep = false; }
    return !dep;
  }
  /* Takes back a start made before the held route's day: the START, the start notice, a chosen no-route day
     and the start-list ticks of that earlier day. Stops, the truck, the outbox and the close-out are untouched. */
  function retireStaleStart() {
    if (!staleStart()) return false;
    shift.startedAt = null;
    shift.startedDay = null;
    shift.startRouteSent = false;
    shift.manualMode = false;
    shift.startChecklist = {};
    shift.startRouteEta = '';
    shift.startRouteCustomerId = '';
    shift.startRouteCustomerName = '';
    saveShift();
    return true;
  }
  /* The one way a real shift is marked started. */
  function markShiftStarted() {
    retireStaleStart();
    if (!shift.startedAt) { shift.startedAt = Date.now(); shift.startedDay = bizToday() || null; }
  }
  /* "Friday", or "tomorrow" when it is. */
  function routeDayName(d) {
    try {
      return new Date(String(d) + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    } catch (e) { return String(d); }
  }
  function routeDayWord(d) {
    var t = bizToday();
    var tm = (t && HSFBusinessDate.addDays) ? HSFBusinessDate.addDays(t, 1) : '';
    return d && d === tm ? 'tomorrow' : routeDayName(d);
  }
  /* THE NIGHT BEFORE (owner 2026-10-15): "The only thing these guys need to see the night before is: what do I
     need to prepare." Redesigned 2026-10-16 (release-c-1): the owner did not like a button with the weekday under it.
     Now ONE card: the day, who he is delivering to (each name opens that order, read only), when to be at the barn,
     and one primary button that opens Ready for tomorrow. */
  function prepareLabel() {
    return 'Prepare for ' + routeDayWord(heldRouteDate());
  }
  /* BE AT THE BARN BY (owner 2026-10-16: "show the barn time, a little overestimated so they arrive early"). The
     approved barn start rounded DOWN to the quarter hour, then 15 minutes earlier: 6:45 -> 6:30, 6:52 -> 6:30,
     7:00 -> 6:45. Null when the route carries no barn time; the card then says nothing about the barn. */
  function barnByMin(startMin) {
    var m = Number(startMin);
    if (startMin === null || startMin === undefined || startMin === '' || !isFinite(m)) return null;
    return Math.max(0, Math.floor(m / 15) * 15 - 15);
  }
  function clockOfMin(min) {
    var h24 = Math.floor(min / 60) % 24, mm = min % 60;
    var h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return h12 + ':' + (mm < 10 ? '0' : '') + mm + ' ' + (h24 < 12 ? 'AM' : 'PM');
  }
  /* The customers of the held route, in route order, each once (the trips of one order are one customer). */
  function nightCustomers() {
    var seen = {}, out = [];
    shift.stops.forEach(function (st) {
      var key = st.sharedOrderId || st.id;
      if (seen[key]) return;
      seen[key] = true;
      out.push(st);
    });
    return out;
  }
  function nightCustomerLinks(cls) {
    return '<ul class="' + (cls || 'nightcard-who') + '">' + nightCustomers().map(function (st) {
      /* A plain link, not a data-act: looking at an order records nothing. */
      return '<li><a href="#/stop/' + esc(st.id) + '" data-night-customer="' + esc(st.id) + '">' +
        esc(st.name || st.address || 'Customer') + '</a></li>';
    }).join('') + '</ul>';
  }
  function nightCardHtml() {
    var d = heldRouteDate();
    var word = routeDayWord(d), day = routeDayName(d);
    var by = barnByMin(routeShape().barnStartMin);
    return '<section class="nightcard" data-night-before="' + esc(d) + '">' +
      '<p class="nightcard-day">' + esc(word === 'tomorrow' ? 'Tomorrow, ' + day : day) + '</p>' +
      nightCustomerLinks('nightcard-who') +
      (by === null ? ''
        : '<p class="nightcard-barn" data-barn-by="' + esc(clockOfMin(by)) + '">Be at the barn by <strong>' +
            esc(clockOfMin(by)) + '</strong></p>') +
      btn(esc(prepareLabel()), 'goto-checkapp', 'btn--primary btn--big') +
    '</section>';
  }
  /* The same one action, in a screen's bottom bar (Stops, a customer looked at the night before). */
  function prepareButtonHtml(cls) {
    return '<div data-night-before="' + esc(heldRouteDate()) + '">' +
      btn(esc(prepareLabel()), 'goto-checkapp', cls || 'btn--primary btn--big') +
      '</div>';
  }
  function notYetWords() {
    return 'This route is for ' + routeDayName(heldRouteDate()) + '. Start it that morning.';
  }

  /* ONE ROUTE TRUTH, ONE DRIVER (5.0H.81 Stage A).

     On 2026-09-12 the phone's readiness check said "ready", the departure
     checklist accepted every item, and Home offered "Start shift checklist",
     while no route existed on the phone or the server. Every one of those
     surfaces had its own idea of the route. They all read this now: what is on
     this phone (the shift, which is the execution store) and what the server
     said last time it was asked. */
  function routeTruthNow() {
    try {
      if (window.HSF && HSF.shared && HSF.shared.routeTruth) return HSF.shared.routeTruth();
    } catch (e) { /* fall through to the local view */ }
    var r = routeShape();
    return { hasRoute: !!r.routeId, routeId: r.routeId || null, version: r.routeVersion || null,
      date: r.routeDate || null, stops: shift.stops.length, server: 'UNKNOWN',
      syncing: false, pendingUpdate: false, checkedAt: null };
  }
  /* The paired identity is the driver. A typed name is only a fallback for a
     phone that has never been paired (Practice, or the very first minute). */
  function pairedName() {
    try {
      var st = window.HSF && HSF.shared && HSF.shared.status ? HSF.shared.status() : null;
      return st && st.paired && st.driver && st.driver.name ? String(st.driver.name) : '';
    } catch (e) { return ''; }
  }
  function canonicalDriverName() {
    return pairedName() || settings.driverName || shift.driverName || '';
  }
  /* The two older copies follow the paired identity, so nothing that still
     reads them can disagree with WHO ARE YOU?. */
  function syncIdentityCopies() {
    var p = pairedName();
    if (!p) return;
    var changed = false;
    if (settings.driverName !== p) { settings.driverName = p; changed = true; }
    if (shift.driverName !== p) { shift.driverName = p; saveShift(); }
    if (changed) saveSettings();
  }
  /* The one sentence about a route that is not on this phone, from what the
     server said last: being planned, none, or could not ask. */
  function routeMissingWords(truth) {
    if (truth.server === 'DRAFT') return 'Lyle has not sent your route yet. It is still being planned.';
    if (truth.server === 'NONE') return 'No route is assigned to you yet.';
    return 'Could not reach HSF to check for your route. Get on signal and try again.';
  }

  function stopLoad(stop) {
    var n = Number(stop && stop.loadIndex);
    return n >= 1 ? Math.floor(n) : 1;
  }

  /* The server's count, but never smaller than the bands actually present: a
     stop on load 2 proves there are two loads whatever the header says. */
  function loadCount() {
    var n = Number(routeShape().loadCount) || 1;
    for (var i = 0; i < shift.stops.length; i++) {
      var b = stopLoad(shift.stops[i]);
      if (b > n) n = b;
    }
    return Math.max(1, n);
  }

  /* UNKNOWN stays UNKNOWN. A capacity the driver never measured is not a
     number, and a load screen that invented a denominator would be the
     capacity lie in a new place. */
  function capacityJe() {
    var c = routeShape().capacityJe;
    return (c === null || c === undefined || c === '') ? null : Number(c);
  }

  function stopsInLoad(n) {
    return shift.stops.filter(function (s) { return stopLoad(s) === n; });
  }

  function loadPlannedJe(n) {
    return stopsInLoad(n).reduce(function (t, s) { return t + (Number(s.loadJe) || 0); }, 0);
  }

  /* Pieces, for the driver counting wheelbarrows at the barn. Null the moment
     one package cannot be priced in pieces — a partial sum here would tell a
     driver they had enough wood. */
  function loadPlannedPieces(n) {
    var stops = stopsInLoad(n);
    if (!stops.length) return null;
    /* A fill-my-space stop has no piece quantity to load: its count is an estimate. */
    if (stops.some(isFillStop)) return null;
    var total = 0;
    for (var i = 0; i < stops.length; i++) {
      var target = stopTargetCount(stops[i], stdPk(stops[i]));
      if (!target) return null;
      total += target;
    }
    return total;
  }

  function loadState(n) {
    if (!shift.loads || typeof shift.loads !== 'object') shift.loads = {};
    var key = String(n);
    if (!shift.loads[key]) shift.loads[key] = {};
    return shift.loads[key];
  }

  function loadConfirmed(n) { return !!loadState(n).confirmedAt; }

  /* WHICH LOAD THE DRIVER IS ON RIGHT NOW: the band of the next undelivered
     stop. Once every stop is done the day is on its last load, which is what
     the return checklist is about. */
  function activeLoad() {
    var next = nextPendingStop();
    if (next) return stopLoad(next);
    return loadCount();
  }

  /* TRUE WHEN THE TRUCK HAS TO GO BACK TO THE BARN BEFORE THE NEXT CUSTOMER.
     This is the fact that used to be invisible. */
  function reloadDue() {
    var n = activeLoad();
    return n > 1 && !loadConfirmed(n) && !!nextPendingStop();
  }

  function loadLabel(n) {
    var total = loadCount();
    return total > 1 ? ('Load ' + n + ' of ' + total) : 'The load';
  }

  /* WHERE LOAD n IS PICKED UP, when it is not the barn (5.0H.49).

     Null means the barn, which is every load of almost every Saturday. The
     route payload only lists a load the Operator deliberately moved because he
     is bringing the wood out there himself. A route downloaded before this
     build has no list at all and correctly reads as "always the barn". */
  function loadPlace(n) {
    var list = routeShape().loadPoints || [];
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].load_index) === Number(n)) return list[i];
    }
    return null;
  }

  /* ---- CANONICAL ITEM LINES (5.0H.14, Gate 1) --------------------------------

     Every function below reads `stop.items` when the stop has them and falls
     back to the legacy single `pkg` only for a stop that genuinely has none.
     The fallback is compatibility for routes downloaded before this build — it
     is not a shortcut for a mixed order, and nothing here ever collapses two
     lines back into one synthetic package. */

  function stopLines(stop) {
    var lines;
    if (stop && Array.isArray(stop.items) && stop.items.length) lines = stop.items;
    else if (!stop || !stop.pkg) return [];
    /* A legacy stop is one line of one package — true, and stated as such. */
    else lines = [{ package: stop.pkg, quantity: 1,
              customPieces: stop.pkg === 'CUSTOM' ? (stop.customPieces || null) : null,
              seq: 1, done: 0, legacy: true }];
    /* FILL MY SPACE (0082): the stop's CUSTOM line is "fill the space", and its piece count is
       the PLANNING ESTIMATE. Marked on a copy so every label below can say so; nothing mutates. */
    if (!stop.fillMySpace) return lines;
    return lines.map(function (l) {
      if (l.package !== 'CUSTOM') return l;
      var c = {}; for (var k in l) if (Object.prototype.hasOwnProperty.call(l, k)) c[k] = l[k];
      c.fillMySpace = true;
      return c;
    });
  }

  /* ---- FILL MY SPACE (0082) --------------------------------------------------

     Three quantities that must never be confused:
       PLANNING ESTIMATE  the CUSTOM line's count (~275): truck capacity only, never a stop
                          condition, never a quote;
       LOAD RESERVE       what to bring: enough to fill the space, the truck limit is the
                          ceiling (not stored; said on the load screen);
       ACTUAL COUNT       what the driver stacked, set at SPACE FULL (or CUSTOMER SAID STOP);
                          the only number that prices, pays, books and closes the stop. */
  function isFillStop(s) {
    if (!s || !s.fillMySpace) return false;
    return stopLines(s).some(function (l) { return l.package === 'CUSTOM'; });
  }
  function fillEstimate(s) {
    var n = 0;
    stopLines(s).forEach(function (l) {
      if (l.package === 'CUSTOM') n += (Number(l.customPieces) || 0) * (Number(l.quantity) || 1);
    });
    return n > 0 ? n : null;
  }
  function loadHasFill(n) {
    return stopsInLoad(n).some(isFillStop);
  }
  /* What a load holding a fill-my-space stop is expected to need, said as an estimate. */
  function loadFillNeedWords(n) {
    var est = 0, fixed = 0;
    stopsInLoad(n).forEach(function (s) {
      if (isFillStop(s)) {
        est += fillEstimate(s) || 0;
        stopLines(s).forEach(function (l) {
          if (l.package !== 'CUSTOM') fixed += pkgTargetCount(l.package, stdPk(s)) * (Number(l.quantity) || 1);
        });
      } else {
        fixed += stopTargetCount(s, stdPk(s)) || 0;
      }
    });
    return (est ? '~' + est + ' pieces to fill the space (planning estimate, not what to deliver)'
                : 'Fill the space (no planning estimate)') +
      (fixed ? ' + ' + fixed + ' pieces for the other packages' : '');
  }
  /* The amount a list shows beside a stop. A fill-my-space stop has no price until the actual
     count sets it; the approved estimate is never shown as what the customer owes. */
  function dueWords(s) {
    if (isFillStop(s) && !customCountFinal(s)) return 'price from the actual count';
    var c = stopDueCents(s);
    return c ? '$' + money(fromCents(c)) : null;
  }
  var FILL_LOAD_WORDS = 'Load for fill my space: bring enough to fill the space; the truck limit is the ceiling.';
  /* The stop card's fill block. The estimate is visibly secondary, and the photo line is the
     honest fallback: HSF has no in-app customer photo, so it never shows an image. */
  function fillTargetHtml(s) {
    if (!isFillStop(s)) return '';
    var est = fillEstimate(s);
    var f = s.flow || {};
    var counted = stopTotalPieces(s);
    var actual = customCountFinal(s)
      ? counted + ' pieces' + (f.finalBy === 'SPACE_FULL' ? ' (SPACE FULL)' : '')
      : (counted > 0 ? 'TBD — ' + counted + ' counted so far' : 'TBD');
    return '<div class="note note--brand fms-target" data-fill-target="' + esc(s.id) + '">' +
      '<p class="mb0 fms-head"><strong>FILL MY SPACE</strong></p>' +
      '<p class="mb0 fms-goal"><strong>Fill the customer’s rack/space completely</strong></p>' +
      '<p class="small muted mb0 fms-est">' +
        (est ? 'Planning estimate ~' + est + ' pieces (truck planning only) · DO NOT STOP AT ' + est
             : 'No planning estimate (truck planning only)') + '</p>' +
      '<p class="mb0 fms-actual"><strong>Actual delivered: ' + esc(actual) + '</strong></p>' +
      '<p class="mb0 fms-home">Customer may not be home</p>' +
      '<p class="mb0 fms-photo">Photo/reference: SENT BY TEXT — no in-app photo on this order</p>' +
    '</div>';
  }

  function lineLabel(line) {
    if (line.package === 'CUSTOM') {
      if (line.fillMySpace) {
        return 'FILL MY SPACE (planning estimate ' +
          (line.customPieces ? '~' + line.customPieces : 'none') + ', not a limit)';
      }
      return line.customPieces ? line.customPieces + ' pieces' : 'Custom order';
    }
    var meta = SOP.PACKAGE_META[line.package];
    return meta ? meta.label : line.package;
  }

  /* "1 Sophomore + 1 Junior", "2 Juniors" — what the driver is actually
     carrying, in the words the business uses. */
  function itemsLabel(stop) {
    var lines = stopLines(stop);
    if (!lines.length) return '';
    return lines.map(function (l) {
      var label = lineLabel(l);
      if (l.quantity > 1) {
        /* Pluralise the package name, not the piece count. */
        return l.quantity + ' ' + (l.package === 'CUSTOM' ? label : label + 's');
      }
      return (l.package === 'CUSTOM' ? '' : '1 ') + label;
    }).join(' + ');
  }

  function totalPieces(stop) {
    return stopLines(stop).reduce(function (n, l) {
      var per = l.package === 'CUSTOM'
        ? (Number(l.customPieces) || 0)
        : pkgTargetCount(l.package);
      return n + per * (Number(l.quantity) || 1);
    }, 0);
  }

  function pkgLabel(stop) {
    /* Mixed stops answer with their lines. A caller wanting one short word for
       a single-package stop still gets exactly what it always got. */
    var lines = stopLines(stop);
    if (lines.length > 1 || (lines.length === 1 && lines[0].quantity > 1)) {
      return itemsLabel(stop);
    }
    if (stop.pkg === 'CUSTOM') {
      if (isFillStop(stop)) return 'FILL MY SPACE';
      return stop.customDesc ? stop.customDesc : 'Custom order';
    }
    return SOP.PACKAGE_META[stop.pkg] ? SOP.PACKAGE_META[stop.pkg].label : stop.pkg;
  }

  /* THE WHOLE STOP'S PIECE TARGET (5.0H.14, Gate 1).

     Every count check on the phone used `pkgTargetCount(s.pkg)` — one package,
     quantity implicitly one. So a driver delivering TWO Juniors was asked to
     count one Junior's worth of pieces and told they were finished. That is
     half an order left in the truck with a green tick next to it.

     Summed across the real lines, with each line's own quantity. A stop with
     no item lines behaves exactly as before. */
  function stopTargetCount(stop, pkgs) {
    var lines = stopLines(stop);
    if (!lines.length) return 0;
    return lines.reduce(function (n, l) {
      var key = l.package === 'SENIOR' ? 'SENIOR' : l.package;
      var per = l.package === 'CUSTOM'
        ? (Number(l.customPieces) || 0)
        : pkgTargetCount(key, pkgs);
      return n + per * (Number(l.quantity) || 1);
    }, 0);
  }

  function pkgTargetCount(pkgKey, pkgs) {
    pkgs = pkgs || settings.packages;
    if (pkgKey === 'SENIOR') return pkgs.JUNIOR.count;
    if (pkgs[pkgKey]) return pkgs[pkgKey].count;
    return 0;
  }

  /* HOW MANY SEPARATE STACKS THIS STOP IS (5.0H.15, Codex finding 5).

     This read `PACKAGE_META[stop.pkg]`, which for a mixed order is
     PACKAGE_META['MIXED'] — undefined — so every mixed delivery collapsed to
     ONE section and one combined counter. Two Juniors and a Sophomore were
     counted as a single undifferentiated pile, which is exactly the flattening
     the item lines were introduced to stop.

     A Senior is three Junior-sized sections; a quantity of two is two of that
     package's sections. Summed across the real lines, so the driver counts
     what they are actually stacking. */
  function sectionCount(stop) {
    var lines = stopLines(stop);
    if (!lines.length) {
      var meta = SOP.PACKAGE_META[stop.pkg];
      return meta ? meta.sections : 1;
    }
    return lines.reduce(function (n, l) {
      var m = SOP.PACKAGE_META[l.package];
      var per = m && m.sections ? m.sections : 1;
      return n + per * (Number(l.quantity) || 1);
    }, 0) || 1;
  }

  /* Which LINE a given section belongs to, so the count screen can name the
     package the driver is standing in front of rather than "section 3 of 5". */
  /* =============================================================
     Toast + modal
     ============================================================= */

  var toastTimer = null;
  function toast(msg) {
    var t = el('toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  var modalOnConfirm = null;
  var modalOnCancel = null;
  function openModal(opts) {
    el('modalTitle').textContent = opts.title || '';
    el('modalBody').innerHTML = opts.bodyHtml || '';
    var actions = el('modalActions');
    actions.innerHTML =
      '<button type="button" class="btn ' + (opts.danger ? 'btn--danger' : 'btn--primary') + '" data-modal="confirm">' +
        esc(opts.confirmLabel || 'Confirm') + '</button>' +
      (opts.single ? '' :
        '<button type="button" class="btn btn--ghost" data-modal="cancel">' +
        esc(opts.cancelLabel || 'Cancel') + '</button>');
    modalOnConfirm = opts.onConfirm || null;
    modalOnCancel = opts.onCancel || null;
    el('modalBackdrop').hidden = false;
    decorateZoomables();
    var first = actions.querySelector('button');
    if (first) first.focus();
  }

  /* Info-only sheet (quick tools): one Close button. */
  function openSheet(title, bodyHtml) {
    openModal({ title: title, bodyHtml: bodyHtml, confirmLabel: 'Close', single: true, onConfirm: function () { closeModal(); } });
  }
  function closeModal() {
    el('modalBackdrop').hidden = true;
    modalOnConfirm = null;
    modalOnCancel = null;
  }

  /* =============================================================
     Copy / share
     ============================================================= */

  function copyText(text) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '0';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        toast(ok ? 'Copied' : 'Could not copy');
      } catch (e) {
        toast('Could not copy');
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Copied'); }, fallback);
    } else {
      fallback();
    }
  }

  /* TEXT THIS CUSTOMER (5.0H.59, Phase 1C).
   *
   * THE FIELD PROBLEM. A driver taps Share, picks Messages, and gets the
   * prepared text in a blank message addressed to nobody. Messages has no idea
   * which customer this is. Going back to HSF to find the number, then back to
   * Messages, loses the thread — and the driver is standing in somebody's
   * driveway holding a phone.
   *
   * The number was never missing. `s.phone` has been sitting in the same stop
   * object the screen is already rendering; `shareText` simply took a string
   * and threw the stop away.
   *
   * WHAT APPLE ACTUALLY SUPPORTS. The documented `sms:` URL carries a
   * RECIPIENT and not a body. `?body=` is an undocumented trick that works on
   * some versions and silently drops the text on others, and a message that
   * arrives empty is worse than one that never opened. So HSF does the half
   * that is guaranteed, in the order that survives either outcome:
   *
   *   1. copy the exact approved words to the clipboard FIRST
   *   2. open Messages addressed to that customer
   *   3. the driver holds and pastes
   *
   * If the copy fails, Messages is NOT opened — an addressed blank message the
   * driver has to compose from memory is exactly the trap this replaces.
   *
   * PRACTICE NEVER OPENS A REAL THREAD. It cannot: the guard is the first line,
   * before the number is even read. */
  /* THE ONE NUMBER TUTORIAL MODE IS EVER ALLOWED TO OPEN (5.0H.63).
   *
   * 770-555-0134 is inside the NANP block reserved for fiction — 555-0100 to
   * 555-0199 is guaranteed never to be assigned to a real subscriber — and it
   * is already the number this repository's own message tests use.
   *
   * Two independent gates stand between Tutorial Mode and a real customer, and
   * they are independent on purpose:
   *
   *   the tutorial's fixture stops carry this number and no other, AND
   *   the adapter below re-derives the digits and compares them to this
   *   constant before it will open anything.
   *
   * So substituting a real number would require a bug in BOTH the fixture and
   * the launcher at the same time. A single mistake in either one fails
   * closed. */
  var lastSmsUrl = null;
  var TUTORIAL_PHONE = '(770) 555-0134';
  var TUTORIAL_DIGITS = '7705550134';

  function textCustomer(phone, text, opts) {
    opts = opts || {};
    var digits = telDigits(phone);

    /* PRACTICE STILL NEVER OPENS A REAL THREAD. Tutorial Mode is the one
       exception and only for the fictitious number above — because the whole
       point of the tutorial is to teach the app-switch, and a driver who has
       never left HSF for Messages has not been taught it. */
    if (practiceState.active) {
      if (!tutorialActive()) {
        toast('PRACTICE — nothing sent. On a route this opens Messages to the customer.');
        return { opened: false, practice: true };
      }
      if (digits !== TUTORIAL_DIGITS) {
        /* Fail closed and loudly. Reaching here means a tutorial fixture is
           carrying something other than the reserved number, which is a defect
           and not a thing to paper over. */
        toast('TUTORIAL — that is not the practice number. Nothing was opened.');
        return { opened: false, tutorial: true, refused: 'NOT_THE_TUTORIAL_NUMBER' };
      }
    }

    if (!digits) {
      /* No number on this stop. Copy anyway and say so plainly: the driver can
         still send it from wherever they have the number, and a silent no-op
         would read as a broken button. */
      copyText(text);
      toast('Copied. There is no phone number on this stop — tell the Operator.');
      return { opened: false, reason: 'NO_PHONE' };
    }

    /* THE ONE PLACE THE APP LEAVES ITSELF (5.0H.63).
     *
     * Routed through a named seam so what HSF decided to open is inspectable.
     * Before this, the only record that the launch happened at all was a
     * `location.href` assignment inside a closure — untestable, and on iOS
     * indistinguishable from doing nothing. `lastSmsUrl` is what the tutorial
     * suite asserts on, and it is the difference between proving the adapter
     * addressed the fictitious number and merely believing it did. */
    var go = function () {
      var url = 'sms:' + digits;
      lastSmsUrl = url;
      /* The stop and the step are already in the URL hash, and iOS returns to
         this page rather than reloading it — so coming back from Messages lands
         exactly where the driver left. `location.href` rather than window.open:
         a popup blocker cannot swallow it. */
      try { window.location.href = url; }
      catch (e) { toast('Could not open Messages. The text is copied — send it by hand.'); }
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('Copied — paste it in Messages');
        go();
      }, function () {
        /* THE ONE CASE WHERE MESSAGES MUST NOT OPEN. */
        toast('Could not copy the message. Copy it by hand first, then text them.');
      });
      return { opened: true, phone_digits: digits.length };
    }

    copyText(text);
    go();
    return { opened: true, phone_digits: digits.length, legacy_copy: true };
  }

  /* The customer-message row: one dominant action that carries the number, and
     COPY beside it for a driver who would rather do it their own way. */
  function textCustomerRow(act, stopId) {
    return '<div class="btn-row">' +
      btn('Copy', act + '-copy', 'btn--dark', { id: stopId }) +
      btn('TEXT CUSTOMER', act + '-text', 'btn--primary', { id: stopId }) +
      '</div>';
  }

  function shareText(text) {
    if (practiceState.active) {
      toast('PRACTICE — nothing sent. On a route this opens Messages.');
      return;
    }
    if (navigator.share) {
      navigator.share({ text: text }).catch(function () { /* user cancelled or share unavailable */ });
    } else {
      copyText(text);
      toast('Copied. Paste it into Messages.');
    }
  }

  /* =============================================================
     Offline readiness
     ============================================================= */

  var offlineState = { checked: false, ready: false, missing: [], pageStale: false };

  /* OFFLINE READY ANSWERS ONE QUESTION (FR1, 2026-09-25): can the app this
     phone BOOTS run with no signal? That is the controlling worker's
     generation, complete, and in control.

     It used to open `self.HSF_CACHE` here, the name baked into THIS document.
     `caches.open` creates what it does not find, so an out-of-date tab (or this
     app, mid-session, just after an update) re-created the generation the new
     worker had just retired, and the phone read as a half-finished update from
     then on. The page now never creates a cache: `HSF_offlineGeneration`
     (precache-manifest.js) asks the worker, and without one only reads a cache
     that already exists. `either cached key satisfies both` shell keys, as
     before, because the host redirects one to the other. */
  function applyGeneration(st) {
    var swSupported = ('serviceWorker' in navigator);
    offlineState = {
      checked: true,
      ready: !!(st && st.complete && (st.controlling || !swSupported)),
      missing: (st && st.missing && st.missing.length) ? st.missing
        : ((st && st.complete && swSupported && !st.controlling)
            ? [{ label: 'The offline part of the app is not running yet' }] : []),
      pageStale: !!(st && st.page_stale),
      generation: (st && st.generation) || null
    };
    return offlineState;
  }

  function afterOfflineCheck(st) {
    /* The departure checklist's system items read the same truth, so a phone
       that just became ready confirms them without anybody tapping. */
    try {
      if (window.HSF && HSF.shared && HSF.shared.runSystemReadiness && HSF.shared.readinessState &&
          HSF.shared.readinessState()) {
        HSF.shared.runSystemReadiness(readinessDate());
      }
    } catch (e) { /* a status refresh must never break anything */ }
    return st;
  }

  function checkOfflineReady() {
    if (!('caches' in window) || typeof self.HSF_offlineGeneration !== 'function') {
      offlineState = { checked: true, ready: false, pageStale: false,
        missing: [{ label: 'Offline storage not available in this browser' }] };
      return Promise.resolve(offlineState);
    }
    return self.HSF_offlineGeneration().then(applyGeneration).then(afterOfflineCheck, function () {
      offlineState = { checked: true, ready: false, pageStale: false,
        missing: [{ label: 'Could not read the offline cache' }] };
      return offlineState;
    });
  }

  function offlineStripHtml() {
    if (!offlineState.checked) {
      return '<div class="statusstrip statusstrip--bad"><span class="statusstrip-dot"></span>Checking offline status…</div>';
    }
    if (offlineState.ready) {
      return '<div class="statusstrip statusstrip--ok"><span class="statusstrip-dot"></span>OFFLINE READY</div>';
    }
    return '<div class="statusstrip statusstrip--bad"><span class="statusstrip-dot"></span>NOT YET READY FOR OFFLINE</div>';
  }

  /* =============================================================
     Small HTML builders
     ============================================================= */

  function btn(label, act, cls, data, disabled) {
    var attrs = '';
    if (data) Object.keys(data).forEach(function (k) { attrs += ' data-' + k + '="' + esc(data[k]) + '"'; });
    return '<button type="button" class="btn ' + (cls || '') + '" data-act="' + esc(act) + '"' + attrs +
           (disabled ? ' disabled' : '') + '>' + label + '</button>';
  }

  /* `key` identifies the checklist item; extra.data carries the stop id. */
  function checkRow(key, text, checked, act, extra) {
    extra = extra || {};
    var attrs = '';
    if (extra.data) Object.keys(extra.data).forEach(function (k) { attrs += ' data-' + k + '="' + esc(extra.data[k]) + '"'; });
    return '<button type="button" class="check' + (extra.required ? ' check--required' : '') + '" ' +
      'aria-pressed="' + (checked ? 'true' : 'false') + '" data-act="' + esc(act) + '" data-key="' + esc(key) + '"' + attrs + '>' +
      '<span class="check-box" aria-hidden="true">&#10003;</span>' +
      '<span class="check-txt">' + esc(text) +
      (extra.hint ? '<small>' + esc(extra.hint) + '</small>' : '') +
      (extra.needsNet ? '<small><span class="tag-net">Needs signal</span></small>' : '') +
      '</span></button>';
  }

  /* SAY THIS TO THE CUSTOMER (livefix-3-store-4): the words a driver says at the door, on the screen in large
     type, never folded into a "more detail". His own words are fine, and that is said small. */
  /* THE AGENDA IS FIVE POINTS, NOT A SCRIPT (owner 2026-10-15). Each is a question to the driver, ticked one by
     one; the agenda counts as said (f.checks.agenda, which the gate and the close-out read) only with all five.
     One example below, on the screen. */
  var AGENDA_POINTS = [
    { k: 'time', q: 'Did you open with: In order to make the best use of your time?' },
    { k: 'truck', q: 'Did you say you\u2019ll show them to the truck and talk a little about the wood?' },
    { k: 'where', q: 'Did you say they\u2019ll show you where they want the wood?' },
    { k: 'payment', q: 'Did you say you\u2019ll do the stacking, and once they\u2019re 100% satisfied, you\u2019ll collect payment?', important: true },
    { k: 'works', q: 'Did you ask: Does that work for you? Let me know if you have any questions.' }
  ];
  /* A stop that had the agenda ticked before the five points existed counts all five as said. */
  function agendaPointsLegacy(f) {
    return !!f.checks.agenda && !AGENDA_POINTS.some(function (p) { return ('agenda_' + p.k) in f.checks; });
  }
  function agendaPointOn(f, k) { return agendaPointsLegacy(f) || !!f.checks['agenda_' + k]; }
  /* A TRIP AFTER WHICH ANOTHER TRIP OF THE ORDER COMES (release-c-1): nothing is collected on it, so point 4 and the
     example say payment is on the last trip. The last (paying) trip keeps the ordinary words. */
  var AGENDA_PAY_LATER = 'Did you say payment is collected on the last trip, once everything is stacked and they\u2019re 100% satisfied?';
  var AGENDA_EXAMPLE_PAY = 'I\'ll do the stacking, and after you\'re 100% satisfied, we\'ll collect payment.';
  var AGENDA_EXAMPLE_PAY_LATER = 'I\'ll do the stacking, and we\'ll collect payment on the last trip, once everything is here and you\'re 100% satisfied.';
  function agendaPointsFor(s) {
    if (!laterTripFollows(s)) return AGENDA_POINTS;
    return AGENDA_POINTS.map(function (p) { return p.k === 'payment' ? { k: p.k, q: AGENDA_PAY_LATER, important: true } : p; });
  }
  function agendaExampleFor(s) {
    var ex = SOP.MESSAGES.agendaExample;
    return laterTripFollows(s) ? ex.replace(AGENDA_EXAMPLE_PAY, AGENDA_EXAMPLE_PAY_LATER) : ex;
  }
  function agendaPointsHtml(s) {
    var f = s.flow;
    return '<div class="saythis" data-say="agenda">' +
      '<div class="saythis-head">Say something like this to the customer</div>' +
      '<div class="saythis-points">' + agendaPointsFor(s).map(function (p, i) {
        var on = agendaPointOn(f, p.k);
        return '<button type="button" class="saypoint' + (p.important ? ' saypoint--important' : '') + '" aria-pressed="' + (on ? 'true' : 'false') + '" ' +
          'data-act="flow-work-check" data-key="agenda_' + p.k + '" data-id="' + esc(s.id) + '">' +
          '<span class="saypoint-box" aria-hidden="true">&#10003;</span>' +
          '<span class="saypoint-txt">' + (p.important ? '<span class="saypoint-flag">\u26a0 IMPORTANT</span>' : '') +
            (i + 1) + '. ' + esc(p.q) + '</span></button>';
      }).join('') + '</div>' +
      '<div class="saythis-example"><div class="saythis-exlabel">FOR EXAMPLE</div>' +
        '<p class="saythis-words">\u201c' + esc(agendaExampleFor(s)) + '\u201d</p></div>' +
      '<p class="saythis-note">Your own words are fine. Hit all five points.</p>' +
    '</div>';
  }

  function sayThisHtml(kind, words) {
    return '<div class="saythis" data-say="' + esc(kind) + '">' +
      '<div class="saythis-head">Say something like this to the customer</div>' +
      '<p class="saythis-words">\u201c' + esc(words) + '\u201d</p>' +
      '<p class="saythis-note">Your own words are fine. Cover every part.</p>' +
    '</div>';
  }

  function helpBlock(title, text) {
    return '<details class="help"><summary>' + esc(title) + '</summary><div class="help-body">' +
      String(text).split('\n').map(function (line) {
        if (!line.trim()) return '';
        if (line.trim().charAt(0) === '•') return '<p>' + esc(line.trim()) + '</p>';
        return '<p>' + esc(line) + '</p>';
      }).join('') + '</div></details>';
  }

  function msgBlock(text, plain) {
    return '<div class="msg' + (plain ? ' msg--plain' : '') + '" id="msgBlock">' + esc(text) + '</div>';
  }

  function copyShareRow(act) {
    return '<div class="btn-row">' +
      btn('Copy', act + '-copy', 'btn--dark') +
      btn('Share', act + '-share', 'btn--primary') +
      '</div>';
  }

  function field(label, inputHtml, hint) {
    return '<div class="field"><label class="field-label">' + esc(label) + '</label>' + inputHtml +
      (hint ? '<div class="field-hint">' + hint + '</div>' : '') + '</div>';
  }

  function textInput(bind, value, opts) {
    opts = opts || {};
    return '<input type="' + (opts.type || 'text') + '" data-bind="' + esc(bind) + '" value="' + esc(value || '') + '"' +
      (opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '') +
      (opts.inputmode ? ' inputmode="' + esc(opts.inputmode) + '"' : '') +
      (opts.autocomplete ? ' autocomplete="' + esc(opts.autocomplete) + '"' : ' autocomplete="off"') +
      (opts.id ? ' id="' + esc(opts.id) + '"' : '') + '>';
  }

  function textArea(bind, value, opts) {
    opts = opts || {};
    return '<textarea data-bind="' + esc(bind) + '"' +
      (opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '') +
      (opts.rows ? ' rows="' + opts.rows + '"' : '') +
      (opts.id ? ' id="' + esc(opts.id) + '"' : '') + '>' + esc(value || '') + '</textarea>';
  }

  function selectInput(bind, value, options) {
    return '<select data-bind="' + esc(bind) + '">' + options.map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (String(value) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('') + '</select>';
  }

  function optRow(label, act, active, cls, data) {
    var attrs = '';
    if (data) Object.keys(data).forEach(function (k) { attrs += ' data-' + k + '="' + esc(data[k]) + '"'; });
    return '<button type="button" class="opt ' + (cls || '') + '" aria-pressed="' + (active ? 'true' : 'false') +
      '" data-act="' + esc(act) + '"' + attrs + '>' + esc(label) + '</button>';
  }

  function netTag(label) {
    return '<span class="tag-net">' + esc(label || 'Needs signal') + '</span>';
  }

  function telDigits(s) { return String(s || '').replace(/[^0-9+]/g, ''); }

  /* A phone-call control. Real mode renders a tel: link; Practice Mode renders
     a simulated button so a trainee can never place a real call. */
  /* A PLAIN TEXT TO THE CUSTOMER (FR1). No drafted words: this is the
     "I am at your door" kind of text a driver types himself. Practice never
     opens a real thread, exactly like phoneAction. */
  function smsAction(label, phone, cls) {
    if (practiceState.active) {
      return '<button type="button" class="btn ' + (cls || '') + '" data-act="sim-call" data-phone="' +
        esc(phone || '') + '">' + label + '</button>';
    }
    var digits = telDigits(phone);
    if (!digits) return '';
    return '<a class="btn ' + (cls || '') + '" href="sms:' + esc(digits) + '">' + label + '</a>';
  }

  function phoneAction(label, phone, cls) {
    if (practiceState.active) {
      return '<button type="button" class="btn ' + (cls || '') + '" data-act="sim-call" data-phone="' +
        esc(phone || '') + '">' + label + '</button>';
    }
    var digits = telDigits(phone);
    if (!digits) return '';
    return '<a class="btn ' + (cls || '') + '" href="tel:' + esc(digits) + '">' + label + '</a>';
  }

  /* External navigation links. Universal URLs, no API key; they need signal
     and open the native apps. Practice Mode simulates them. */
  function mapsUrl(address) {
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(address) +
      '&travelmode=driving&dir_action=navigate';
  }
  function wazeUrl(address) {
    return 'https://waze.com/ul?q=' + encodeURIComponent(address) + '&navigate=yes';
  }
  function mapButtonsHtml(address, big) {
    if (!String(address || '').trim()) return '<div class="note note--warn small">No address on this stop.</div>';
    var cls = big ? 'btn--dark btn--big' : 'btn--dark btn--sm';
    return '<div class="btn-row">' +
      extLinkAction('OPEN IN WAZE', wazeUrl(address), cls) +
      extLinkAction('OPEN IN GOOGLE MAPS', mapsUrl(address), cls) +
      '</div>' +
      '<p class="small muted center">' + netTag('Navigation needs signal') + '</p>';
  }

  /* Same idea for external links (review page, etc.). */
  function extLinkAction(label, url, cls) {
    if (practiceState.active) {
      return '<button type="button" class="btn ' + (cls || '') + '" data-act="sim-open">' + label + '</button>';
    }
    return '<a class="btn ' + (cls || '') + '" href="' + esc(url) + '" target="_blank" rel="noopener">' + label + '</a>';
  }

  /* =============================================================
     Router
     ============================================================= */

  var route = { name: 'home', id: '', extra: '' };

  function parseHash() {
    var h = (location.hash || '').replace(/^#\/?/, '');
    var parts = h.split('/').filter(Boolean);
    if (!parts.length) return { name: 'home', id: '', extra: '' };
    return { name: parts[0], id: parts[1] || '', extra: parts[2] || '' };
  }

  function go(path) {
    if (location.hash === '#/' + path) render();
    else location.hash = '#/' + path;
  }

  function goBack() {
    if (history.length > 1) history.back();
    else go('home');
  }

  /* =============================================================
     Screens
     ============================================================= */

  var Screens = {};

  /* ---------- Setup / first run ---------- */

  /* INSIDE THE HSF DRIVER iPHONE APP (livefix-3-store-1). The native shell appends "HSFDriverNative/1" to the
     user agent. The token is the test: a Home Screen web app is standalone too, and it still needs the Safari
     steps. Inside the iPhone app every "open this in Safari / Add to Home Screen" hint is wrong (the app IS
     installed) and App Review reads it as a website wrapper. */
  function inNativeApp() {
    try { return /\bHSFDriverNative\/\d/.test(String((navigator && navigator.userAgent) || '')); }
    catch (e) { return false; }
  }
  /* Settings cards are numbered as drawn: without the Home Screen card the rest move up by one. */
  function cardNo(n) { return inNativeApp() && n > 2 ? n - 1 : n; }

  /* The privacy policy and the support page live beside the app (privacy.html, support.html). A link opens
     in its own browser window (target=_blank), like the map and review links, so the driver keeps their place. */
  var PRIVACY_URL = './privacy.html';
  var SUPPORT_URL = './support.html';
  var HSF_DATA_EMAIL = 'highschool.firewood@gmail.com';
  function docLink(label, url) {
    return '<a class="btn btn--ghost btn--sm" href="' + esc(url) + '" target="_blank" rel="noopener">' + label + '</a>';
  }
  function privacyCardHtml() {
    return '<div class="card" id="privacyCard">' +
      '<h3 class="h3">Privacy and your data</h3>' +
      '<p class="small muted">What the app collects, why, who sees it, how long HSF keeps it, and how to ask ' +
        'HSF to delete it.</p>' +
      '<div class="btn-row">' +
        docLink('Privacy policy', PRIVACY_URL) +
        docLink('Help and support', SUPPORT_URL) +
      '</div>' +
      btn('Delete my data', 'goto-mydata', 'btn--ghost btn--sm') +
    '</div>';
  }

  /* DELETE MY DATA (livefix-3-store-1). A driver's account is made by HSF, not in the app, so there is nothing
     to delete in the app itself. The request goes to HSF by email, which is what the privacy policy promises:
     HSF deletes the driver's data within 30 days, and says what it had to keep (pay, tax or legal records).
     Nothing is sent from the phone and nothing is deleted when a button is tapped. */
  function myDataMailto() {
    var who = pairedName();
    return 'mailto:' + HSF_DATA_EMAIL + '?subject=' + encodeURIComponent('Delete my HSF Driver data') +
      '&body=' + encodeURIComponent('Please delete my HSF Driver data.' + (who ? '\n\nDriver: ' + who : ''));
  }
  Screens.mydata = function () {
    return {
      title: 'Delete my data',
      showBack: true,
      html:
        '<div class="note note--info" id="myDataNote">Your driver profile is made by HSF, so asking HSF to ' +
          'delete your data is an email. <strong>Nothing is deleted when you tap the button below.</strong> ' +
          'It opens an email to HSF that you can send.</div>' +
        '<div class="card"><h3 class="h3">What happens</h3>' +
          '<ul class="list small">' +
            '<li>HSF deletes your driver data within 30 days, including your location history.</li>' +
            '<li>If HSF has to keep something for pay, tax or legal reasons (hours, deliveries and money ' +
              'you recorded), it tells you what it kept and why.</li>' +
          '</ul>' +
          '<a class="btn btn--primary" id="myDataEmail" href="' + esc(myDataMailto()) + '">EMAIL HSF TO DELETE MY DATA</a>' +
          '<p class="small muted">Or write to <strong>' + esc(HSF_DATA_EMAIL) + '</strong> and say you want your ' +
            'HSF Driver data deleted' + (pairedName() ? ', with the name ' + esc(pairedName()) : '') + '.</p>' +
        '</div>' +
        '<div class="card"><h3 class="h3">This phone</h3>' +
          '<p class="small">SWITCH DRIVER (in Settings) disconnects this phone from your name. Deleting the app ' +
            'removes what is stored on this phone. Neither one deletes what HSF holds.</p>' +
          docLink('Privacy policy', PRIVACY_URL) +
        '</div>'
    };
  };

  /* ALERTS ON THIS PHONE (driver-push-1, owner 2026-10-17: "make sure the app can send notifications to the
     drivers. Make it easy for them."). The state is one answer from driver-shared.mjs (alertsState); these two
     draw it. HOME SHOWS SOMETHING ONLY WHEN ALERTS ARE NOT ON AND HE CAN DO SOMETHING ABOUT IT (the owner's rule:
     status only when wrong), and never during a route he has started: a card about alerts must not sit between a
     driver and his next stop. */
  function alertsNow() {
    try { return window.HSF && HSF.shared && HSF.shared.alertsState ? HSF.shared.alertsState() : null; }
    catch (e) { return null; }
  }
  /* The three steps an iPhone needs before it can get any web alert at all: Apple delivers them only to an app on
     the Home Screen. Plain words, one action each. */
  function alertsHomeScreenSteps() {
    return '<ol class="help-body" style="padding-left:22px;margin:6px 0 0">' +
      '<li>Tap <strong>Share</strong> (the square with the arrow, at the bottom of Safari).</li>' +
      '<li>Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>' +
      '<li>Open <strong>HSF</strong> from your Home Screen. The <strong>TURN ON ALERTS</strong> button is there.</li>' +
    '</ol>';
  }
  function alertsBlockedSteps() {
    return '<p class="small mb0">' + (/iPhone|iPad|iPod/.test(String(navigator.userAgent || ''))
      ? 'Open the iPhone <strong>Settings</strong> app, tap <strong>Notifications</strong>, tap <strong>HSF</strong>, ' +
        'turn on <strong>Allow Notifications</strong>.'
      : 'Tap the lock or the three dots by the address, then <strong>Notifications</strong>, then <strong>Allow</strong>.') +
      '</p>';
  }
  function alertsCardHtml() {
    if (practiceState.active || previewMode() || shift.startedAt) return '';
    var a = alertsNow();
    if (!a) return '';
    if (a.state === 'OFF') {
      return '<section class="card card--brand" data-alerts="off">' +
        '<p class="mb0"><strong>Get a buzz when your route is ready</strong> and the day before you drive.</p>' +
        /* Big, but not red: Home has ONE primary action and it is the day's next step (owner UX rule). */
        btn(a.busy ? 'TURNING ON…' : 'TURN ON ALERTS', 'alerts-on', 'btn--dark btn--big', null, a.busy) +
        (a.message ? '<p class="small mb0">' + esc(a.message) + '</p>' : '') +
      '</section>';
    }
    if (a.state === 'NEEDS_HOME_SCREEN') {
      return '<section class="card" data-alerts="home-screen">' +
        '<p class="mb0"><strong>Get HSF alerts on this iPhone</strong></p>' +
        alertsHomeScreenSteps() +
      '</section>';
    }
    if (a.state === 'BLOCKED') {
      return '<section class="card" data-alerts="blocked">' +
        '<p class="mb0"><strong>HSF alerts are blocked on this phone</strong></p>' +
        alertsBlockedSteps() +
      '</section>';
    }
    return '';
  }
  /* Settings: the same answer, always shown, with the test. */
  function alertsSettingsHtml() {
    var a = alertsNow();
    if (!a || a.state === 'NOT_PAIRED' || a.state === 'UNKNOWN') return '';
    var body;
    switch (a.state) {
      case 'ON':
        body = '<p class="small mb0"><strong>Alerts are on for this phone.</strong> HSF tells you when your route is ' +
            'ready or changes, the morning before you drive, and at 7 PM the night before if you have not got ready.</p>' +
          btn('Send me a test alert', 'alerts-test', 'btn--ghost btn--sm');
        break;
      case 'OFF':
        body = '<p class="small mb0">Alerts are off. HSF can tell you when your route is ready and the day before you drive.</p>' +
          btn(a.busy ? 'TURNING ON…' : 'TURN ON ALERTS', 'alerts-on', 'btn--dark', null, a.busy) +
          (a.message ? '<p class="small mb0">' + esc(a.message) + '</p>' : '');
        break;
      case 'NEEDS_HOME_SCREEN':
        body = '<p class="small mb0">An iPhone gets HSF alerts only from the Home Screen app.</p>' + alertsHomeScreenSteps();
        break;
      case 'BLOCKED':
        body = '<p class="small mb0"><strong>Alerts are blocked on this phone.</strong></p>' + alertsBlockedSteps();
        break;
      case 'NATIVE':
        body = '<p class="small mb0">Alerts are not in the HSF iPhone app yet. They come in a later update of the app.</p>';
        break;
      default:
        body = '<p class="small mb0">This phone cannot get HSF alerts. An iPhone needs iOS 16.4 or newer.</p>';
    }
    return '<div class="card" data-alerts-settings="' + esc(a.state) + '"><h3 class="h3">Alerts</h3>' + body + '</div>';
  }

  /* The one place a driver can turn sharing off by hand, and the plain
     statement of what is collected and when. */
  function locationSettingsHtml() {
    var st = null;
    try { st = window.HSF && HSF.shared && HSF.shared.locationState
      ? HSF.shared.locationState() : null; } catch (e) { st = null; }
    var sit = st && st.situation;
    var on = !!(st && st.sharing);
    return '<div class="card">' +
      '<h3 class="h3">' + cardNo(5) + '. Location</h3>' +
      '<p class="small mb0"><strong>' + esc(sit ? sit.headline : 'Location sharing off') + '</strong></p>' +
      '<p class="small muted">HSF sees where your truck is only while a route is active: from GO to FINISH DAY ' +
        '(on a one-load day, from START THE ROUTE). It also stops when HSF closes the day or the delivery date ' +
        'has passed. Nothing is collected at any other time.</p>' +
      /* WHY, IN FULL (owner 2026-10-07; App Review 5.1.1). The same purposes the iPhone permission prompts and
         the privacy policy state, including the owner's 90-day rule for raw points (2026-10-15; the deletion job
         is location-retention.mjs and runs once location.raw_retention_days is 90). */
      '<p class="small muted">HSF uses your route location and speed for customer arrival times and dispatch, ' +
        'for your safety, to review how routes are driven (including speed), and to evaluate driver ' +
        'performance, for example when deciding who gets more routes or more responsibility. Individual ' +
        'location points are deleted after 90 days; daily summaries are kept as work records. You can also ask ' +
        'HSF to delete your data sooner (Privacy and your data, below).</p>' +
      (on ? btn('Turn off sharing for this route', 'loc-stop', 'btn--ghost btn--sm') : '') +
      /* TURNED OFF BY HIM, TURNED BACK ON BY HIM (release-c location). Lyle is told when a driver turns
         sharing off mid-route and asks him to turn it back on; this is where. Only for the route he turned
         it off on, and only while that day is today (the server refuses a past or finished day anyway). */
      (!on && st && st.turned_off && st.turned_off.route_id &&
        String(st.turned_off.date || '') >= bizToday()
        ? '<p class="small"><strong>You turned location sharing off for this route.</strong></p>' +
          btn('TURN LOCATION SHARING BACK ON', 'loc-restart', 'btn--primary btn--sm')
        : '') +
      '<div class="btn-row">' + docLink('Privacy policy', PRIVACY_URL) + '</div>' +
    '</div>';
  }

  /* YOU BRING, AS A CHECK-OFF (owner 2026-10-14: "make them have to check off what they have to bring
     for the app"). HSF provides no wheelbarrow, strap or cleanup tool. Telling a driver was not
     enough, so the same sentence now sits above three real checkboxes (labels in sop-data.js beside
     the checklist they match) on the setup screen, at the start of Practice Mode and on READY FOR
     TOMORROW. A tick is a statement, not a commit: it never moves the driver on by itself, so the
     big button underneath keeps being the only thing that looks like a commit.

     ONE RECORD PER PHONE, kept on the phone (localStorage, with an in-memory copy for a phone that
     refuses to keep anything):
       { driver, items:{barrow,strap,blower}, on, for, setup }
     driver  the paired driver's id. A phone re-paired to a DIFFERENT driver is asked again.
     on      the business day the ticks were made.   for  the route day the screen was about.
     setup   true once all three were ticked together; it is what lets a driver past SETUP and into
             PRACTICE, and it is never re-asked for the same driver.
     The night-before check is stricter: ticks count for that date only (ticked today, or ticked
     for exactly that route day), so every new date starts unticked. */
  var GEAR_KEY = 'hsf_driver_gear_v1';
  var gearMem = null, gearNoStore = false;
  function gearItemDefs() {
    var y = (window.HSF && HSF.YOU_BRING) || null;
    return (y && y.items) || [];
  }
  function gearDriverId() {
    try {
      var st = window.HSF && HSF.shared && HSF.shared.status ? HSF.shared.status() : null;
      return st && st.paired && st.driver && st.driver.id ? String(st.driver.id) : '';
    } catch (e) { return ''; }
  }
  function gearRead() {
    if (gearNoStore) return gearMem;
    try {
      var raw = localStorage.getItem(GEAR_KEY);
      var r = raw ? JSON.parse(raw) : null;
      return r && typeof r === 'object' ? r : null;
    } catch (e) { return gearMem; }
  }
  /* A phone that accepts a write and keeps nothing (private mode) still keeps the answer for this
     session, so a driver is never stuck at a gate he has already ticked. */
  function gearWrite(rec) {
    gearMem = rec;
    try {
      var j = JSON.stringify(rec);
      localStorage.setItem(GEAR_KEY, j);
      gearNoStore = localStorage.getItem(GEAR_KEY) !== j;
    } catch (e) { gearNoStore = true; }
  }
  function gearToday() { return HSFBusinessDate.today(); }
  /* What the boxes show. ctx 'setup' (setup and Practice) honours a finished setup for this driver;
     ctx 'night' (READY FOR TOMORROW) only honours ticks that are about that date. */
  function gearTicks(ctx, date) {
    var out = {}, rec = gearRead();
    gearItemDefs().forEach(function (d) { out[d.id] = false; });
    if (!rec || !rec.items || (rec.driver && String(rec.driver) !== gearDriverId())) return out;
    if (ctx === 'setup' && rec.setup) {
      Object.keys(out).forEach(function (k) { out[k] = true; });
      return out;
    }
    /* Ticked today, ticked for this route day, or ticked the evening before it (release-c-1: a driver who ticked the
       three in setup is never asked again the same day or on the route's morning). */
    var eve = (date && HSFBusinessDate.addDays) ? HSFBusinessDate.addDays(date, -1) : '';
    var fresh = rec.on === gearToday() || (!!date && (rec.for === date || (!!eve && rec.on === eve)));
    if (fresh) Object.keys(out).forEach(function (k) { out[k] = !!rec.items[k]; });
    return out;
  }
  function gearAll(ctx, date) {
    var t = gearTicks(ctx, date), defs = gearItemDefs();
    return defs.length > 0 && defs.every(function (d) { return !!t[d.id]; });
  }
  /* Did this phone's driver confirm the gear for this date? Read by the shared layer for the receipt. */
  function gearConfirmedFor(date) { return gearAll('night', date || readinessDate()); }

  /* NO WHEELBARROW OR STRAP = YOU CAN'T DRIVE (owner 2026-10-17, after Bowman reached the barn with no
     wheelbarrow). The `must` items (wheelbarrow, strap) come first, big and red, under the owner's plain
     words; the leaf blower or broom stays, quieter, after them. Still three real checkboxes and nothing
     else: a tick is a statement, not a commit. */
  function gearMustLine(words) {
    return '<p class="gear-must-line" data-gear="must-line">' + esc(words) + '</p>';
  }
  function youBringHtml(ctx) {
    var y = (window.HSF && HSF.YOU_BRING) || null;
    if (!y) return '';
    var date = ctx === 'night' ? readinessDate() : '';
    var ticks = gearTicks(ctx, date);
    var row = function (it) {
      var on = !!ticks[it.id];
      return '<label class="check check--gear ' + (it.must ? 'check--gear-must' : 'check--gear-quiet') + (on ? ' check--on' : '') +
          '" data-gear-item="' + esc(it.id) + '">' +
        '<input type="checkbox" class="gear-cb" data-act="gear-tick" data-key="' + esc(it.id) + '" data-ctx="' + esc(ctx || 'setup') + '"' +
          (on ? ' checked' : '') + '>' +
        '<span class="check-txt">' + esc(it.text) + '</span></label>';
    };
    var items = y.items || [];
    var must = items.filter(function (it) { return it.must; });
    var rest = items.filter(function (it) { return !it.must; });
    return '<div data-gear="youbring">' +
      '<div class="note note--warn" role="note" style="margin-bottom:8px">' +
        '<strong>' + esc(y.title) + '</strong>' +
        '<p class="mb0" style="margin-top:4px">' + esc(y.text) + '</p>' +
      '</div>' +
      '<div class="gear-ticks" role="group" aria-label="' + esc(y.title) + '" style="margin-bottom:12px">' +
        (must.length ? '<div class="gear-must" data-gear="must">' + (y.must ? gearMustLine(y.must) : '') +
          must.map(row).join('') + '</div>' : '') +
        rest.map(row).join('') +
      '</div>' +
    '</div>';
  }

  Screens.setup = function () {
    var s = settings;
    var t = truckProfile();
    var missingHtml = '';
    if (offlineState.checked && !offlineState.ready) {
      missingHtml = '<ul class="list small" style="margin-top:8px">' + offlineState.missing.map(function (m) {
        return '<li>Missing: ' + esc(m.label) + '</li>';
      }).join('') + '</ul>';
    }

    return {
      title: 'Set up this phone',
      showBack: s.configured,
      html:
        '<div class="hero"><img src="./assets/img/logo-wordmark.png" alt="High School Firewood"></div>' +
        '<p class="lead center">High School Firewood — Driver</p>' +
        '<p class="sub center">Turn the Driver SOP into a guided route. Works with no service once it is set up.</p>' +
        youBringHtml('setup') +

        /* GREEN AND A BIG RED BUTTON SAYING DO IT ARE NOT BOTH TRUE (5.0H.64).

           The owner's own screenshot of this screen showed OFFLINE READY and,
           directly under it, a full-width primary button reading "Prepare for
           offline use". A driver reads that as: it is ready, and it still needs
           preparing. One of those has to be wrong, and it is the button.

           It also competed with the real first-run job. On an unpaired phone
           the only thing that matters is WHO ARE YOU?, and a second scarlet
           button underneath it makes two equal-looking tasks out of one.

           So: when readiness is green the state is shown and the repair shrinks
           to a quiet "Check again". When it is not green the button stays big,
           because then it IS the thing to do — and the sentence says to do it
           while there is still signal, which is the part that matters. */
        '<div class="card' + (offlineState.ready ? '' : ' card--brand') + '">' +
          '<h3 class="h3">1. Prepare for offline use</h3>' +
          offlineStripHtml() + missingHtml +
          (offlineState.checked && offlineState.ready
            ? btn('Check again', 'prepare-offline', 'btn--quiet btn--sm') +
              '<p class="small muted mb0">This phone already has the whole app, the ' +
                'package photos and all three QR codes saved on it. There is ' +
                'nothing to do here.</p>'
            : btn('Prepare for offline use', 'prepare-offline', 'btn--primary') +
              '<p class="small muted mb0">Do this once <strong>while you still have ' +
                'signal</strong>. It saves the package photos, all three QR codes, ' +
                'and the whole app onto the phone.</p>') +
        '</div>' +

        /* Not inside the iPhone app: it is already installed (inNativeApp). */
        (inNativeApp() ? '' :
        '<div class="card" data-install-hint="home-screen">' +
          '<h3 class="h3">2. Add to Home Screen</h3>' +
          '<ol class="help-body" style="padding-left:22px;margin:0">' +
            '<li>Open this page in <strong>Safari</strong> on the iPhone.</li>' +
            '<li>Tap the <strong>Share</strong> button (square with an up arrow).</li>' +
            '<li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>' +
            '<li>Tap <strong>Add</strong>. Open the tool from the icon from now on.</li>' +
          '</ol>' +
        '</div>') +

        '<div class="card">' +
          '<h3 class="h3">' + cardNo(3) + '. Test it offline</h3>' +
          '<p class="small">Once the strip says OFFLINE READY: Airplane Mode on, ' +
            (inNativeApp() ? 'open HSF' : 'open from the icon') +
            ', confirm the photos and QRs appear, Airplane Mode off.</p>' +
          btn('Open the offline test page', 'goto-offlinetest', 'btn--ghost') +
          /* And the one-sentence answer, for a driver who does not want to run
             a test — he wants to know whether Saturday will work. */
          btn('READY FOR TOMORROW', 'goto-checkapp', 'btn--primary') +
        '</div>' +

        /* ONE DRIVER PER PHONE (5.0H.81 Stage A). WHO ARE YOU? at the top of
           this screen is the identity. A typed name beside it was a second
           answer to the same question; it is gone. SWITCH DRIVER is explicit. */
        '<div class="card">' +
          '<h3 class="h3">' + cardNo(4) + '. Driver</h3>' +
          (pairedName()
            ? '<p class="lead" style="font-size:18px">' + esc(pairedName()) + '</p>' +
              btn('SWITCH DRIVER', 'shared-unpair', 'btn--quiet btn--sm')
            : '<p class="small muted mb0">Choose your name at the top of this screen. ' +
              'That is who this phone belongs to.</p>') +
        '</div>' +

        /* LOCATION, WHERE A PRIVACY DECISION BELONGS (5.0H.51, Part 19).
         *
         * Sharing starts when the truck leaves the barn and stops when the
         * route is closed — it is a consequence of the work, not a switch to
         * remember. So the off-switch is here rather than on the route screen,
         * where it sat under the driver's thumb all morning looking like one of
         * the day's next actions.
         *
         * It is not hidden and it is never blocked. A person can always stop
         * being located. */
        locationSettingsHtml() +

        /* driver-push-1: alerts, and the test. Unnumbered so the numbered cards above and below keep their numbers. */
        alertsSettingsHtml() +

        '<div class="card">' +
          '<h3 class="h3">' + cardNo(6) + '. Current truck</h3>' +
          '<p class="small muted"><strong>This is a local draft.</strong> ' +
            'What the Operator actually plans with is <em>My truck</em> above, which lives ' +
            'on the server. Anything typed here stays on this phone until you enter it there.</p>' +
          '<div class="field-2">' +
            field('Year', textInput('settings.truck.year', t.year, { inputmode: 'numeric', placeholder: '2015' })) +
            field('Make', textInput('settings.truck.make', t.make, { placeholder: 'Ford' })) +
          '</div>' +
          '<div class="field-2">' +
            field('Model', textInput('settings.truck.model', t.model, { placeholder: 'F-150' })) +
            field('Trim (if known)', textInput('settings.truck.trim', t.trim, { placeholder: 'XLT' })) +
          '</div>' +
          '<div class="field-2">' +
            field('Cab style (if known)', textInput('settings.truck.cab', t.cab, { placeholder: 'SuperCrew' })) +
            field('Bed length (if known)', textInput('settings.truck.bed', t.bed, { placeholder: "6.5'" })) +
          '</div>' +
          field('Configuration / notes (optional)', textArea('settings.truck.notes', t.notes, { rows: 2 })) +
          field('Mose combined weight of occupants and cargo (optional)', textInput('settings.truck.maxWeight', t.maxWeight, { placeholder: 'From the door-jamb Tire and Loading label' })) +
        '</div>' +

        /* 5.0C: this phone's connection to the Operator. */
        (function () {
          var st = (window.HSF && HSF.shared && HSF.shared.status) ? HSF.shared.status() : null;
          if (!st) return '';
          if (!st.paired) {
            /* 5.0H.58: choosing a name at the top of this screen IS the whole
               setup. No code, no request, nobody to approve it. */
            return '<div class="card card--brand">' +
              '<div class="card-head"><h3>This phone is not set up yet</h3>' +
                '<span class="pill pill--warn">NO NAME CHOSEN</span></div>' +
              '<p class="small muted">Choose your name at the top of this screen. ' +
                'That sets the phone up as yours, and your assigned route arrives on ' +
                'its own — you never type a customer in by hand, and you never type a ' +
                'code.</p>' +
            '</div>';
          }
          return '<div class="card">' +
            '<div class="card-head"><h3>Connected to the Operator</h3><span class="pill pill--ok">CONNECTED</span></div>' +
            '<dl class="kvlist">' +
              '<div class="kv"><dt>Driver</dt><dd>' + esc(st.driver ? st.driver.name : '—') + '</dd></div>' +
              '<div class="kv"><dt>Last checked</dt><dd>' + esc(st.lastSyncAt ? new Date(st.lastSyncAt).toLocaleString() : 'not yet') + '</dd></div>' +
              '<div class="kv"><dt>Waiting to send</dt><dd>' + st.queued + '</dd></div>' +
              (st.dead ? '<div class="kv"><dt>Rejected</dt><dd>' + st.dead + ' (tell the Operator)</dd></div>' : '') +
            '</dl>' +
            btn('SWITCH DRIVER', 'shared-unpair', 'btn--quiet btn--sm') +
          '</div>';
        })() +

        privacyCardHtml() +

        '<div class="card">' +
          '<h3 class="h3">About</h3>' +
          '<div class="note note--ok" style="margin-top:6px">' +
            '<strong>CURRENT VERSION</strong><br>' +
            esc(APP_BUILD) + '<br>' +
            'Cache: ' + esc(self.HSF_CACHE) + '<br>' +
            'Release: ' + esc(APP_RELEASE) +
          '</div>' +
          '<p class="small muted mb0">' + esc(APP_BUILD) + ' · cache ' + esc(self.HSF_CACHE) + ' · standards rev ' + (settings.pkgRev || 1) + '</p>' +
          btn('BOOT DIAGNOSTICS', 'goto-bootdiag', 'btn--ghost btn--sm') +
          /* A repair control, not a normal step: the same sync the app runs on
             its own. Here so a person helping over the phone can name it. */
          btn('GET LATEST ROUTE (repair)', 'shared-sync', 'btn--ghost btn--sm') +
        '</div>' +

        '<div class="card">' +
          '<h3 class="h3">Business standards (view only)</h3>' +
          standardsHtml() +
          '<p class="small muted">Package counts, prices, payment and review settings are operator-controlled.</p>' +
          btn('Operator Settings (PIN required)', 'goto-oplock', 'btn--ghost') +
        '</div>' +

        (gearAll('setup') ? '' :
          '<p class="small" data-gear="setup-hint"><strong>Tick what you bring, near the top of this screen, to continue.</strong></p>') +
        btn(s.configured ? 'Save' : 'Save and start', 'finish-setup', 'btn--primary btn--big', null, !gearAll('setup'))
    };
  };

  /* ---------- Boot diagnostics ----------
     For the one conversation that starts "it won't open". Everything here is
     about this phone and this app: no customer name, no address, no phone
     number, nothing from a route. */

  Screens.bootdiag = function () {
    var last = readJSON(BOOTLOG_KEY, null);
    var st = {};
    try { st = (window.HSF && HSF.shared && HSF.shared.status()) || {}; } catch (e) { st = {}; }

    var rows = [
      ['Build', APP_BUILD],
      ['Cache version', String(self.HSF_CACHE)],
      ['Last boot', bootInfo.at ? new Date(bootInfo.at).toLocaleString() : 'unknown'],
      ['Screen drawn', bootInfo.renderedAt ? 'yes' : 'NO'],
      ['Opened from', inNativeApp() ? 'HSF Driver iPhone app' : (bootInfo.standalone ? 'Home Screen icon (standalone)' : 'Safari browser tab')],
      ['Offline worker', bootInfo.swController ? 'active' : 'not controlling this page'],
      ['Offline files', offlineState.checked ? (offlineState.ready ? 'all present' : (offlineState.missing.length + ' missing')) : 'not checked'],
      ['Phone storage', st.storagePersistent ? 'PERSISTENT' : 'NORMAL'],
      ['Shared data', st.paired ? ('paired as ' + ((st.driver && st.driver.name) || 'unknown')) : (st.revoked ? 'removed by Operator' : 'not paired')],
      ['Waiting to send', String(st.queued === undefined ? 0 : st.queued)],
      ['Last startup error', (last && last.error) ? last.error : 'none']
    ];

    if (offlineState.checked && !offlineState.ready) {
      rows.push(['Missing files', offlineState.missing.map(function (m) { return m.label; }).join(', ')]);
    }

    return {
      title: 'Boot diagnostics',
      showBack: true,
      html:
        '<div class="note note--info"><strong>What this is:</strong> what happened the last time ' +
          'this app started. Read it to the Operator if the app will not open. ' +
          'There is no customer information on this screen.</div>' +
        '<div class="card"><dl class="kvlist">' +
          rows.map(function (r) {
            return '<div class="kv"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
          }).join('') +
        '</dl></div>' +
        btn('COPY DIAGNOSTICS', 'copy-bootdiag', 'btn--primary') +
        '<div class="card"><h3 class="h3">If the app will not start</h3>' +
          '<p class="small muted">This clears the app files and downloads them again. ' +
            'Your route, your progress and your settings are kept.</p>' +
          btn('REPAIR AND RELOAD', 'boot-repair', 'btn--dark') +
        '</div>'
    };
  };

  function bootDiagText() {
    var last = readJSON(BOOTLOG_KEY, null);
    var st = {};
    try { st = (window.HSF && HSF.shared && HSF.shared.status()) || {}; } catch (e) { st = {}; }
    return [
      'HSF boot diagnostics',
      'build: ' + APP_BUILD,
      'cache: ' + self.HSF_CACHE,
      'last boot: ' + (bootInfo.at || 'unknown'),
      'screen drawn: ' + (bootInfo.renderedAt ? 'yes' : 'no'),
      'standalone: ' + (bootInfo.standalone ? 'yes' : 'no'),
      'sw controlling: ' + (bootInfo.swController ? 'yes' : 'no'),
      'offline files: ' + (offlineState.checked ? (offlineState.ready ? 'ok' : offlineState.missing.length + ' missing') : 'unchecked'),
      'storage: ' + (st.storagePersistent ? 'persistent' : 'normal'),
      'paired: ' + (st.paired ? 'yes' : 'no'),
      'queued: ' + (st.queued === undefined ? 0 : st.queued),
      'last error: ' + ((last && last.error) || 'none')
    ].join('\n');
  }

  /* ---------- Operator Settings: PIN gate ---------- */

  Screens.oplock = function () {
    return {
      title: 'Operator Settings',
      showBack: true,
      html:
        '<div class="note note--info">Business settings are operator-controlled. Enter the operator PIN.</div>' +
        field('PIN', textInput('shift.opPinEntry', '', { type: 'tel', inputmode: 'numeric', placeholder: '••••', id: 'opPinEntry' })) +
        btn('UNLOCK', 'op-unlock', 'btn--primary btn--big') +
        '<p class="small muted center">The PIN protects settings from accidental edits. The phone\u2019s own lock is the real security.</p>'
    };
  };

  Screens.opsettings = function () {
    if (!opUnlocked) { return Screens.oplock(); }
    var s = settings;
    return {
      title: 'Operator Settings',
      showBack: true,
      html:
        '<div class="note note--warn small"><strong>Operator only.</strong> These change how every driver screen prices and behaves.</div>' +

        '<div class="card">' +
          '<h3 class="h3">Package standards</h3>' +
          '<div class="field-2">' +
            field('Freshman pieces', textInput('settings.packages.FRESHMAN.count', s.packages.FRESHMAN.count, { type: 'number', inputmode: 'numeric' })) +
            field('Freshman price $', textInput('settings.packages.FRESHMAN.price', s.packages.FRESHMAN.price, { inputmode: 'decimal' })) +
          '</div>' +
          '<div class="field-2">' +
            field('Sophomore pieces', textInput('settings.packages.SOPHOMORE.count', s.packages.SOPHOMORE.count, { type: 'number', inputmode: 'numeric' })) +
            field('Sophomore price $', textInput('settings.packages.SOPHOMORE.price', s.packages.SOPHOMORE.price, { inputmode: 'decimal' })) +
          '</div>' +
          '<div class="field-2">' +
            field('Junior pieces', textInput('settings.packages.JUNIOR.count', s.packages.JUNIOR.count, { type: 'number', inputmode: 'numeric' })) +
            field('Junior price $', textInput('settings.packages.JUNIOR.price', s.packages.JUNIOR.price, { inputmode: 'decimal' })) +
          '</div>' +
          '<div class="note small"><strong>Senior is a fixed price:</strong> three Junior loads, never 3 × the Junior price — currently ' +
            Pricing.seniorTotalCount(s.packages) + ' pieces / $' + esc(money(fromCents(seniorPriceCentsNow()))) + '.</div>' +
          '<div class="note note--info small">Stops already in progress keep the standard they started with; the driver is offered the update explicitly.</div>' +
        '</div>' +

        '<div class="card">' +
          '<h3 class="h3">Contact & payment destinations</h3>' +
          field('Operator phone number', textInput('settings.operatorPhone', s.operatorPhone, { type: 'tel', inputmode: 'tel' })) +
          field('Approved HSF Zelle recipient', textInput('settings.zelleRecipient', s.zelleRecipient, {}),
            'Email or U.S. mobile number only — never a bank account number. Shows as HIGH SCHOOL FIREWOOD LLC.') +
          field('Venmo recipient name', textInput('settings.venmoHandle', s.venmoHandle, {})) +
          field('Google review link', textInput('settings.reviewLink', s.reviewLink, {})) +
          field('Load / return location', textInput('settings.loadLocation', s.loadLocation, {})) +
        '</div>' +

        '<div class="card">' +
          '<h3 class="h3">Operator PIN</h3>' +
          field('Change PIN', textInput('shift.opPinNew', '', { type: 'tel', inputmode: 'numeric', placeholder: 'New 4-digit PIN', id: 'opPinNew' })) +
          btn('Change PIN', 'op-pin-change', 'btn--ghost btn--sm') +
        '</div>' +

        btn('SAVE OPERATOR SETTINGS', 'op-save', 'btn--primary btn--big') +
        btn('Lock Operator Settings', 'op-lock', 'btn--dark')
    };
  };

  /* ---------- Truck change (mid-shift) ---------- */

  Screens.truck = function () {
    var t = truckProfile();
    var reason = shift.truckChangeReason || '';
    var impact = shift.truckChangeImpact || '';
    return {
      title: 'Change truck',
      showBack: true,
      html:
        '<div class="note note--info">Update the fields to the truck you are actually using, then send the TRUCK CHANGE update.</div>' +
        '<div class="card">' +
          '<div class="field-2">' +
            field('Year', textInput('settings.truck.year', t.year, { inputmode: 'numeric' })) +
            field('Make', textInput('settings.truck.make', t.make, {})) +
          '</div>' +
          '<div class="field-2">' +
            field('Model', textInput('settings.truck.model', t.model, {})) +
            field('Trim', textInput('settings.truck.trim', t.trim, {})) +
          '</div>' +
          '<div class="field-2">' +
            field('Cab style', textInput('settings.truck.cab', t.cab, {})) +
            field('Bed length', textInput('settings.truck.bed', t.bed, {})) +
          '</div>' +
          field('Notes', textArea('settings.truck.notes', t.notes, { rows: 2 })) +
          field('Mose combined weight (optional)', textInput('settings.truck.maxWeight', t.maxWeight, {})) +
        '</div>' +
        '<h2 class="h">Why the change?</h2>' +
        optRow('TEMPORARY TRUCK', 'truck-reason', reason === 'TEMPORARY TRUCK', '', { v: 'TEMPORARY TRUCK' }) +
        optRow('PRIMARY TRUCK UNAVAILABLE', 'truck-reason', reason === 'PRIMARY TRUCK UNAVAILABLE', '', { v: 'PRIMARY TRUCK UNAVAILABLE' }) +
        optRow('OTHER', 'truck-reason', reason === 'OTHER', '', { v: 'OTHER' }) +
        '<h2 class="h" style="margin-top:16px">Route impact</h2>' +
        optRow('NONE — same capacity, plan holds', 'truck-impact', impact === 'NONE', 'opt--ok', { v: 'NONE' }) +
        optRow('UNKNOWN — capacity may differ', 'truck-impact', impact === 'UNKNOWN', 'opt--danger', { v: 'UNKNOWN' }) +
        (impact === 'UNKNOWN'
          ? '<div class="alarm" style="margin-top:12px"><h3>CALL THE OPERATOR</h3><p>Unknown capacity can break the load plan.</p>' +
            phoneAction('CALL OPERATOR', settings.operatorPhone, '') + '</div>' : ''),
      actionbar: btn('SAVE TRUCK + SEND UPDATE TO OUTBOX', 'truck-change-save', 'btn--primary', null, !(reason && impact && truckUsable(t)))
    };
  };

  /* ---------- When he can work (LC1) ---------- */

  /* WHAT THE SERVER SAID, AND WHAT HE IS TYPING. Never persisted to this phone.
     An availability answer is an input to a plan being worked out right now; a
     copy cached here would show him a yes he has since changed, or hide a day
     he has not been asked about yet. The server's view is the only view. */
  var availState = { loading: false, loaded: false, error: null, days: [],
                     today: null, assumed: null, open: null, draft: null, said: null };

  function availDraftFor(day) {
    return { answer: null, start: (day && day.window && day.window.start) || '',
             end: (day && day.window && day.window.end) || '',
             hard: !!(day && day.window && day.window.end_is_hard),
             note: '' };
  }

  Screens.availability = function () {
    var body = '';

    if (availState.loading && !availState.loaded) {
      body = '<div class="note note--info">Checking with HSF…</div>';
    } else if (availState.error) {
      /* NO SIGNAL IS NOT "SAVED". The one thing this screen must never do is
         tell him his answer is in when it is not. */
      body = '<div class="note note--bad"><strong>Could not reach HSF.</strong>' +
        '<p>' + esc(availState.error) + '</p>' +
        '<p>Your answer has not been recorded. Try again when you have signal.</p></div>' +
        btn('TRY AGAIN', 'avail-reload', 'btn--primary');
    } else if (!availState.days.length) {
      body = '<div class="note note--info"><strong>Nothing to answer yet.</strong>' +
        '<p>HSF has not put any work on the calendar. You will be asked when it does.</p></div>' +
        btn('CHECK AGAIN', 'avail-reload', 'btn--quiet btn--sm');
    } else {
      body = availState.days.map(function (d) {
        var open = availState.open === d.date;
        var draft = open && availState.draft ? availState.draft : availDraftFor(d);
        var picked = draft.answer;

        /* WHAT HSF ALREADY THINKS, said before he is asked to change it. */
        var standing = '<p class="sub"><strong>' + esc(d.status_words || 'Not asked yet') + '</strong>';
        if (d.window && (d.window.start || d.window.end)) {
          standing += ' · ' + esc([d.window.start, d.window.end].filter(Boolean).join(' to ')) +
            (d.window.end_is_hard ? ' · you have to be done by then' : '');
        }
        standing += '</p>';

        var warn = d.changing_means
          ? '<div class="note note--' + (d.conflict ? 'bad' : 'warn') + '">' + esc(d.changing_means) + '</div>'
          : '';

        var head = '<h2 class="h">' + esc(d.phrase.charAt(0).toUpperCase() + d.phrase.slice(1)) +
          '</h2><p class="small muted">' + esc(d.date) + '</p>';

        if (!open) {
          return '<div class="card">' + head + standing + warn +
            btn(d.answer ? 'CHANGE MY ANSWER' : 'ANSWER', 'avail-open',
              d.answer ? 'btn--quiet' : 'btn--primary', { date: d.date }) + '</div>';
        }

        /* THREE ANSWERS, IN HIS WORDS. "Yes" is not a booking and the screen
           says so: work still comes from HSF, and this is him saying he could
           do it. Nothing here puts him on a route. */
        var choices =
          optRow('YES — I can work', 'avail-pick', picked === 'YES', 'opt--ok', { date: d.date, v: 'YES' }) +
          optRow('MAYBE — not sure yet', 'avail-pick', picked === 'MAYBE', '', { date: d.date, v: 'MAYBE' }) +
          optRow('NO — I can’t this day', 'avail-pick', picked === 'NO', 'opt--danger', { date: d.date, v: 'NO' });

        var hours = '';
        if (picked === 'YES' || picked === 'MAYBE') {
          hours =
            '<h3 class="h3" style="margin-top:16px">What times?</h3>' +
            '<p class="small muted">Leave these blank if any time works. ' + esc(availState.assumed || '') + '</p>' +
            /* ONE VOCABULARY (LC1.1). The Operator roster asks "Available from" and "Must be
               done by"; so does this. Two screens using different words for the same column is
               how two people end up believing different things about the same Saturday.
               Stacked, not side by side: a native time control beside another one is the layout
               that put a Save button on top of an input on the Operator's phone. */
            field('Available from', textInput('avail.start', draft.start, { type: 'time', id: 'availStart' })) +
            field('Must be done by', textInput('avail.end', draft.end, { type: 'time', id: 'availEnd' })) +
            checkRow('availHard', 'I absolutely have to be done by then', draft.hard, 'avail-hard', { data: { date: d.date } }) +
            /* OS1 owner rule: a finish time the driver types is a real limit; HSF never plans him
               past it. The tick stays as the driver's own emphasis and changes nothing further. */
            '<p class="small muted">HSF will not plan you past a finish time you enter here. ' +
              'Leave it blank if any finish time works.</p>' +
            field('Anything HSF should know (optional)',
              textArea('avail.note', draft.note, { rows: 2, id: 'availNote' }));
        }

        return '<div class="card">' + head + standing + warn + choices + hours +
          '<div style="margin-top:16px">' +
            btn('SEND MY ANSWER', 'avail-send', 'btn--primary', { date: d.date }, !picked) +
            btn('Cancel', 'avail-close', 'btn--quiet btn--sm') +
          '</div></div>';
      }).join('');
    }

    return {
      title: 'When can you work?',
      showBack: true,
      html:
        /* SAID ONCE, AT THE TOP. He is telling HSF what he can do; HSF decides
           the work and tells him separately. Confusing those two is how a
           teenager turns up at a barn expecting a shift nobody planned. */
        '<div class="note note--info">Telling HSF when you are free is not the same as being given ' +
          'work. If there is work for you, HSF will tell you.</div>' +
        (availState.said ? '<div class="note note--ok">' + esc(availState.said) + '</div>' : '') +
        body
    };
  };

  /* ---------- Offline self-test ---------- */

  Screens.offlinetest = function () {
    return {
      title: 'Offline resources',
      showBack: true,
      html:
        offlineStripHtml() +
        '<div class="note note--info"><strong>What this screen is:</strong> the six field resources the app saved onto this phone — three package photos and three QR codes. “Available offline” means they show even with zero signal. During deliveries they are one tap away under PACKAGE PHOTO and QR CODES.</div>' +
        '<p class="sub"><strong>To test it:</strong> turn on Airplane Mode, then reload this screen. All six must still appear.</p>' +
        '<div class="refphoto"><img src="./assets/img/ref-freshman.jpg" alt="Official Freshman package reference photo"><div class="refphoto-cap">1. Freshman package photo</div></div>' +
        '<div class="refphoto"><img src="./assets/img/ref-sophomore.jpg" alt="Official Sophomore package reference photo"><div class="refphoto-cap">2. Sophomore package photo</div></div>' +
        '<div class="refphoto"><img src="./assets/img/ref-junior.jpg" alt="Official Junior package reference photo"><div class="refphoto-cap">3. Junior package photo</div></div>' +
        '<figure class="qr"><img src="./assets/img/qr-google-review.png" alt="Google review QR code"><figcaption>4. Google review QR</figcaption></figure>' +
        '<figure class="qr"><img src="./assets/img/qr-venmo.png" alt="High School Firewood Venmo QR code"><figcaption>5. Venmo QR</figcaption></figure>' +
        '<figure class="qr"><img src="./assets/img/qr-zelle.png" alt="Official High School Firewood Zelle QR code"><figcaption>6. Zelle QR</figcaption></figure>' +
        btn('ALL SIX RESOURCES SHOW', 'resources-confirmed', 'btn--ok btn--big') +
        btn('Re-check offline status', 'recheck-offline', 'btn--ghost')
    };
  };

  /* IS MY APP READY? (5.0H.78)
   *
   * The phone has been computing this verdict since 5.0H.62 and sending it to
   * the Operator, and the driver has never been able to see it. So the first
   * person to learn that Conrad's phone will not run Saturday is Harlan, on
   * Thursday evening, whose only move is to text Conrad and ask him to open the
   * app — which is exactly the thing Conrad could have checked himself.
   *
   * WRITTEN FOR THE DRIVER, NOT FOR THE OPERATOR. The Operator's list says
   * "ask them to open HSF while they have signal", because he is talking about
   * somebody else. The same fact said to the person holding the phone is
   * "open this while you still have signal" — and that is the entire
   * difference between a report and an instruction.
   *
   * IT NEVER SAYS "READY" ON EVIDENCE IT DOES NOT HAVE. A check that could not
   * run says so. A green tick a driver trusts at the barn, where there is no
   * signal to fix anything with, is the single most expensive lie this app
   * could tell.
   */
  var APP_CHECK = { running: false, at: 0, result: null, error: '' };

  /* One sentence per reason, in the second person, ordered worst first. Kept
     beside the driver's screen rather than imported from the server's list:
     the server's wording is about somebody else and must not leak here. */
  var CHECK_SAYS = {
    NOT_PAIRED:            { rank: 0, what: 'This phone is not set up yet.',
                             fix: 'Pick your name on the first screen.' },
    REVOKED:               { rank: 0, what: 'This phone was signed out of HSF.',
                             fix: 'Pick your name again to reconnect.' },
    ROUTE_NOT_DOWNLOADED:  { rank: 1, what: 'Your route is not on this phone yet.',
                             fix: 'Stay on signal for a moment. It downloads by itself.' },
    ROUTE_VERSION_STALE:   { rank: 1, what: 'The route changed and this phone has the old one.',
                             fix: 'Stay on signal for a moment so the new one comes down.' },
    STOP_COUNT_MISMATCH:   { rank: 1, what: 'This phone has a different number of stops than the plan.',
                             fix: 'Stay on signal. If it does not settle, tell Lyle before you drive.' },
    ROUTE_DATE_WRONG:      { rank: 1, what: 'This phone is holding a different day.',
                             fix: 'Stay on signal for a moment.' },
    CACHE_INCOMPLETE:      { rank: 2, what: 'The app is not fully saved on this phone yet.',
                             fix: 'On wifi, tap PREPARE FOR OFFLINE USE and leave it a minute.' },
    NO_SERVICE_WORKER:     { rank: 2, what: 'The offline part of the app is not installed.',
                             fix: 'On wifi, open HSF in Safari and add it to your Home Screen.' },
    MIXED_GENERATION:      { rank: 2, what: 'An app update only half finished.',
                             fix: 'On wifi, close HSF completely and open it again.' },
    QUEUE_CORRUPT:         { rank: 3, what: 'Work saved on this phone cannot be read.',
                             fix: 'Tell Bray before you drive. Do not clear anything yourself.' },
    DEAD_EVENTS:           { rank: 3, what: 'Something you recorded was refused and will not send by itself.',
                             fix: 'Tell Bray before you drive.' },
    STORAGE_PROBE_FAILED:  { rank: 3, what: 'This phone cannot save anything right now.',
                             fix: 'The phone is probably full. Free up space, then check again.' },
    QUEUE_PROBE_FAILED:    { rank: 3, what: 'This phone cannot save anything right now.',
                             fix: 'The phone is probably full. Free up space, then check again.' },
    TRUCK_MISMATCH:        { rank: 4, what: 'The truck on this phone is not the truck in the plan.',
                             fix: 'Check which truck you are taking and tell Lyle.' },
    NO_ROUTE_ON_SERVER:    { rank: 5, what: 'You have no route for this day.',
                             fix: 'Nothing to do. If you think you are working, ask Lyle.' },
    UNSENT_WORK:           { rank: 5, what: 'There is work on this phone still to send.',
                             fix: 'Usually clears itself on signal. Worth another look later.' },
    STORAGE_NOT_PERSISTED: { rank: 6, what: 'The phone may drop saved work if it gets completely full.',
                             fix: 'Nothing to do. This phone can still run the day.' }
  };

  /* A DURABILITY COMPLAINT IS NOT A BREAKAGE. Must agree with
     DURABILITY_REASONS in driver-shared.mjs — a phone whose only complaint is
     this one runs the whole Saturday cold, and telling a driver otherwise on
     Friday night sends him looking for a problem he does not have. */
  var CHECK_DURABILITY = ['STORAGE_NOT_PERSISTED'];

  /* A REASON THIS SCREEN HAS NEVER HEARD OF STILL STOPS THE PHONE.
   *
   * The obvious way to write this is to filter the reason codes down to the
   * ones CHECK_SAYS has wording for. That is a silent green tick waiting to
   * happen: a later pass adds a reason to READY_REASONS in driver-shared.mjs,
   * this list is not updated, the filter drops it, and a driver is told his
   * phone is ready while the phone itself said it was not.
   *
   * So an unknown code keeps its place and gets a sentence that is honest about
   * being unhelpful. A driver who rings Lyle because the app said something
   * vague is in a far better position than one who drove to the barn believing
   * a tick. */
  var CHECK_UNKNOWN = { rank: 2.5,
    what: 'This phone reported a problem this screen does not have words for.',
    fix: 'Tell Lyle or Bray before you drive, and say what the app showed.' };

  function checkWords(code) {
    /* The iPhone app is already installed: "open it in Safari" would be wrong there. */
    if (code === 'NO_SERVICE_WORKER' && inNativeApp()) {
      return { rank: CHECK_SAYS[code].rank, what: CHECK_SAYS[code].what,
               fix: 'On wifi, close HSF completely and open it again.' };
    }
    return CHECK_SAYS[code] || CHECK_UNKNOWN;
  }

  /* RIDERS ARE NOT CHECKS. GEAR_NOT_CONFIRMED travels on the receipt for the Operator; on this
     screen the YOU BRING ticks are the check, so the code never becomes a line or a stop. */
  var CHECK_RIDERS = ['GEAR_NOT_CONFIRMED'];

  function checkReasons(result) {
    var codes = ((result && result.reason_codes) || []).filter(function (c) {
      return CHECK_RIDERS.indexOf(c) === -1; });
    return codes.slice().sort(function (a, b) {
      return checkWords(a).rank - checkWords(b).rank; });
  }

  function checkStops(result) {
    return checkReasons(result).filter(function (c) {
      return CHECK_DURABILITY.indexOf(c) === -1; });
  }

  /* READY FOR TOMORROW (5.0H.81 Stage A), which replaces CHECK MY APP.

     Four lines a driver reads the night before: who this phone is, whether
     the route is on it, whether the app will run with no signal, and a
     verdict. The old screen judged only the phone and said "your route ...
     saved on it" to a phone holding no route at all. This one cannot say
     YOU'RE READY without a route, and it says which of the four is missing. */
  Screens.checkapp = function () {
    var r = APP_CHECK.result;
    var truth = routeTruthNow();
    var who = canonicalDriverName();
    var paired = !!pairedName();
    var stopping = r ? checkStops(r).filter(function (c) {
      return c !== 'ROUTE_NOT_DOWNLOADED' && c !== 'NO_ROUTE_ON_SERVER'; }) : [];
    var minor = r ? checkReasons(r).filter(function (c) {
      return CHECK_DURABILITY.indexOf(c) !== -1; }) : [];
    var phoneOk = !!r && !APP_CHECK.error && stopping.length === 0;
    /* WHAT YOU BRING IS PART OF READY (owner 2026-10-14). All three ticked for this date, or no tick. */
    var gearOk = gearAll('night', readinessDate());
    var ready = paired && truth.hasRoute && phoneOk && gearOk && !APP_CHECK.running;

    var step = function (n, label, ok, words, extra) {
      return '<div class="card' + (ok ? '' : ' card--brand') + '">' +
        '<div class="card-head"><h3>' + n + '. ' + esc(label) + '</h3>' +
          (ok ? '<span class="pill pill--ok">' + '\u2713' + '</span>'
              : '<span class="pill pill--warn">NOT YET</span>') + '</div>' +
        '<p class="small mb0">' + words + '</p>' + (extra || '') +
      '</div>';
    };

    var whoWords = paired ? '<strong>' + esc(who) + '</strong>'
      : 'This phone has no driver yet. Choose your name in Settings.';
    var routeWords, routeExtra = '';
    if (truth.hasRoute) {
      routeWords = '<strong>' + truth.stops + ' stop' + (truth.stops === 1 ? '' : 's') + '</strong>' +
        (truth.date ? ' for ' + esc(truth.date) : '') + '. Route downloaded.' +
        (truth.pendingUpdate ? ' An updated route is waiting: tap USE UPDATED ROUTE on Home.' : '');
      /* Tap a customer to look at the order, read only (release-c-1). */
      if (shift.stops.length) routeExtra = nightCustomerLinks('nightcard-who nightcard-who--list');
    } else if (truth.syncing || APP_CHECK.running) {
      routeWords = 'Getting your route\u2026';
    } else {
      routeWords = esc(routeMissingWords(truth));
      routeExtra = btn('GET LATEST ROUTE', 'route-get', 'btn--primary btn--sm');
    }
    var offlineWords, offlineExtra = '';
    if (APP_CHECK.running) offlineWords = 'Checking what this phone has saved\u2026';
    else if (APP_CHECK.error) offlineWords = 'The check could not run. ' + esc(APP_CHECK.error) + ' Do not assume the phone is ready.';
    else if (!r) offlineWords = 'Not checked yet.';
    else if (stopping.length) {
      offlineWords = 'Fix ' + (stopping.length === 1 ? 'this' : 'these') + ' while you still have signal:';
      offlineExtra = stopping.map(function (c) {
        var w = checkWords(c);
        return '<div class="card card--brand"><p class="small mb0"><strong>' + esc(w.what) +
          '</strong></p><p class="small muted mb0">' + esc(w.fix) + '</p></div>';
      }).join('');
    } else {
      offlineWords = 'The whole app and the photos are saved on this phone. It will run with no signal.';
      offlineExtra = minor.map(function (c) {
        var w = checkWords(c);
        return '<p class="small muted mb0">' + esc(w.what) + ' ' + esc(w.fix) + '</p>';
      }).join('');
    }

    var verdict = ready
      ? '<div class="note note--ok"><strong>YOU\u2019RE READY.</strong> ' + esc(who) + ' \u00b7 ' +
          truth.stops + ' stop' + (truth.stops === 1 ? '' : 's') + ' \u00b7 route downloaded \u00b7 offline ready.</div>'
      : '<div class="note note--warn"><strong>NOT READY YET.</strong> ' +
          (!paired ? 'Choose your name first.'
            : (!truth.hasRoute ? 'Your route is not on this phone.'
              : (APP_CHECK.running || !r ? 'Checking\u2026'
                : (!phoneOk ? 'Fix the item below while you have signal.' : 'Tick what you bring.')))) +
        '</div>';

    /* AN OLD TAB IS A FACT ABOUT THE TAB, NOT THE PHONE (FR1, 2026-09-25).
       When this open document is older than the app the phone boots, the
       phone is still ready: closing this tab is the whole fix, so that is the
       one plain line, and it does not change the verdict. */
    var oldTab = !!((r && r.page_stale) || offlineState.pageStale);
    var oldTabLine = oldTab
      ? '<p class="small" data-old-tab="1"><strong>This is an old HSF tab. Close it and open HSF again.</strong></p>'
      : '';

    return {
      /* The bar title is short because 320px with large type clips anything
         longer; the screen says the whole phrase in its own verdict. */
      title: 'Tomorrow',
      showBack: true,
      html: verdict + oldTabLine + youBringHtml('night') +
        step(1, 'Who you are', paired, whoWords) +
        step(2, 'Your route', truth.hasRoute, routeWords, routeExtra) +
        step(3, 'Offline ready', phoneOk, offlineWords, offlineExtra) +
        btn(APP_CHECK.running ? 'Checking\u2026' : 'CHECK AGAIN', 'run-app-check',
            'btn--primary', null, APP_CHECK.running) +
        '<p class="small muted">Best done on wifi, the night before you drive. Lyle sees this too, so you do not have to text him about it.</p>'
    };
  };

  /* ---------- Home ---------- */

  /* One-tap interruption recovery: back to exactly where the driver was. */
  /* A CUSTOMER WHO IS PART WAY THROUGH (5.0H.58, Phase 1).

     The same test the resume card uses: a stop still PENDING whose service has
     actually started. Anything before that — reading the card, driving there,
     parking — is not work in progress and the logo may leave it freely. */
  function midDeliveryStop() {
    if (route.name !== 'stop' && route.name !== 'stops') return null;
    var open = shift.stops.filter(function (s) {
      return s.status === 'PENDING' && s.flow && s.flow.serviceStartedAt;
    });
    return open.length ? open[0] : null;
  }

  /* ONE CUSTOMER AT A TIME (5.0H.60, Phase 2).

     THE SATURDAY THIS COMES FROM. A driver parked at the first customer at
     9:34, did whatever he did there, then went back to the barn, reloaded, and
     parked at the SECOND customer at 12:58 — with the first still open. The
     app said nothing. Both stops ended the day PENDING and $885 went unbilled.

     5.0H.59 added a RESUME card, which tells him. Telling is not enough: the
     card sat on the home screen and he tapped past it, because nothing in the
     ordinary path ever asked about it.

     SO ORDINARY WORKFLOW NOW STOPS AT THE QUESTION. Opening another customer,
     or starting another load, while one delivery is under way is not refused —
     a driver stuck at a broken customer must never be trapped — but it cannot
     happen SILENTLY. He either goes back and finishes, or he says he could not
     finish and why, and that becomes a real event the Operator can see.

     The three legitimate exits stay open: finish it, the customer cancels, or
     say explicitly that you moved on. What is closed is the fourth one, which
     is walking away without anybody knowing. */
  function openStopOtherThan(targetId) {
    var open = shift.stops.filter(function (s) {
      return s.status === 'PENDING' && s.flow && s.flow.serviceStartedAt &&
             s.id !== targetId;
    });
    return open.length ? open[0] : null;
  }

  /* Ask, then do what he says. `proceed` is the thing he was trying to do. */
  function askAboutTheOpenCustomer(openStop, whatHeWasDoing, proceed) {
    openModal({
      title: 'You are part way through ' + (openStop.name || 'a customer'),
      bodyHtml:
        '<p><strong>' + esc(openStop.name || 'That customer') + '</strong> is not finished. ' +
          'Nothing about them has been recorded yet — not the wood, not the payment.</p>' +
        '<p class="small muted">If you go on to ' + esc(whatHeWasDoing) + ' now, HSF has to ' +
          'know you meant to, or nobody will ever bill for them.</p>',
      /* THE DOMINANT BUTTON IS THE SAFE ONE, and getting that round the wrong
         way is how a confirmation dialog becomes a rubber stamp. The big
         primary button sends him back to finish the customer; leaving them
         unfinished is the quieter, deliberate choice. */
      confirmLabel: 'GO BACK TO ' + String(openStop.name || 'THEM').toUpperCase(),
      cancelLabel: 'I could not finish them',
      onConfirm: function () { closeModal(); go('stop/' + openStop.id); },
      onCancel: function () {
        closeModal();
        askWhyHeMovedOn(openStop, proceed);
      }
    });
  }

  /* A REASON, BECAUSE THE OPERATOR HAS TO ACT ON IT. "He moved on" with no
     reason is a message nobody can do anything with. */
  function askWhyHeMovedOn(openStop, proceed) {
    var REASONS = [
      { v: 'NOBODY_HOME', t: 'Nobody was home' },
      { v: 'CANNOT_ACCESS', t: 'Could not get the truck in' },
      { v: 'CUSTOMER_ASKED', t: 'The customer asked me to come back' },
      { v: 'PROBLEM', t: 'Something went wrong — I will call the Operator' },
      { v: 'OTHER', t: 'Something else' }
    ];
    openModal({
      title: 'What happened at ' + (openStop.name || 'that customer') + '?',
      bodyHtml:
        '<p class="small muted">One tap. The Operator sees this straight away, so ' +
          'they can ring the customer or send somebody back.</p>' +
        '<div class="btn-col">' +
          REASONS.map(function (r) {
            return '<button type="button" class="btn btn--ghost" data-act="movedon-reason" ' +
              'data-id="' + esc(openStop.id) + '" data-v="' + esc(r.v) + '">' +
              esc(r.t) + '</button>';
          }).join('') +
        '</div>',
      /* THE DOMINANT BUTTON IS THE SAFE ONE. Going back and finishing the
         customer is what should happen most of the time, so it is the big
         one; the reasons above it are the deliberate way out. */
      confirmLabel: 'GO BACK TO ' + String(openStop.name || 'THEM').toUpperCase(),
      cancelLabel: 'Not now',
      onConfirm: function () { closeModal(); go('stop/' + openStop.id); },
      onCancel: function () { closeModal(); }
    });
    pendingMoveOn = { stopId: openStop.id, proceed: proceed };
  }

  var pendingMoveOn = null;

  /* Recording it is the whole point: the stop stays PENDING and unresolved, and
     the Operator's day says so by name. */
  function recordMovedOn(stopId, reason) {
    var s = getStop(stopId);
    if (!s) return;
    var words = {
      NOBODY_HOME: 'Nobody was home',
      CANNOT_ACCESS: 'Could not get the truck in',
      CUSTOMER_ASKED: 'The customer asked him to come back',
      PROBLEM: 'Something went wrong',
      OTHER: 'Moved on'
    }[reason] || 'Moved on';
    s.flow.movedOnAt = Date.now();
    s.flow.movedOnReason = reason;
    saveShift();
    sharedMirror('EXCEPTION', s, {
      severity: 'HIGH', type: 'DRIVER_MOVED_ON',
      message: words + ' — the driver moved on with this customer unfinished.'
    });
    toast('Recorded. The Operator can see it.');
    var next = pendingMoveOn && pendingMoveOn.proceed;
    pendingMoveOn = null;
    if (typeof next === 'function') next();
  }

  function resumeCardHtml() {
    var inProgress = shift.stops.filter(function (s) {
      return s.status === 'PENDING' && s.flow.serviceStartedAt;
    });
    if (!inProgress.length) return '';
    if (inProgress.length > 1) {
      return '<div class="card card--brand"><div class="card-head"><h3>Multiple stops in progress</h3>' +
        '<span class="pill pill--warn">Pick one</span></div>' +
        '<p class="small muted">More than one stop was left mid-delivery. Which one are you actually at?</p>' +
        inProgress.map(function (s) {
          return btn('RESUME ' + esc((s.name || 'stop').toUpperCase()) + '<small>' + esc(STEP_LABELS[s.flow.step] || s.flow.step) + '</small>', 'goto-stop', 'btn--dark', { id: s.id });
        }).join('') +
        '</div>';
    }
    var s = inProgress[0];
    var target = stopTargetCount(s, stdPk(s));
    var count = stopTotalPieces(s);
    var pendingN = obPending().length;
    return '<div class="card card--brand">' +
      '<div class="card-head"><h3>Delivery in progress</h3><span class="pill pill--brand">Resume</span></div>' +
      '<dl class="kvlist">' +
        '<div class="kv"><dt>Customer</dt><dd>' + esc(s.name || 'Unnamed') + '</dd></div>' +
        '<div class="kv"><dt>Step</dt><dd>' + esc(STEP_LABELS[s.flow.step] || s.flow.step) + '</dd></div>' +
        (count || target ? '<div class="kv"><dt>Count</dt><dd>' + count + (s.pkg !== 'CUSTOM' && target ? ' / ~' + target : '') + '</dd></div>' : '') +
        (pendingN ? '<div class="kv"><dt>Outbox</dt><dd>' + pendingN + ' pending</dd></div>' : '') +
      '</dl>' +
      btn('RESUME ' + esc((s.name || 'STOP').toUpperCase()), 'goto-stop', 'btn--primary btn--big', { id: s.id }) +
      '</div>';
  }

  function outboxNoteHtml() {
    var n = obPending().length;
    if (!n) return '';
    return '<div class="note note--danger"><strong>' + n + ' required message' + (n === 1 ? '' : 's') + ' not sent yet.</strong> ' +
      btn('Open Outbox', 'goto-outbox', 'btn--dark btn--sm') + '</div>';
  }

  /* FINISH WHAT SATURDAY DID NOT RECORD (5.0H.62, Phase 4).
   *
   * Conrad's two 5 September stops have to be closed honestly. The wrong way
   * is for Bray or Harlan to ring him, write down what he says and type it in:
   * that makes the owner do a driver's job and turns a first-hand account into
   * a second-hand one. The driver who did the work is the right person to
   * record it, and he should not have to be told where to find it.
   *
   * So this sits ABOVE the resume card on the home screen. It is the one thing
   * a driver with an unrecorded day should see first. */
  var unresolvedDays = { checked: false, list: [] };

  function submitCloseout(stopId, delivered, method) {
    if (!(window.HSF && HSF.shared && HSF.shared.recordLateCloseout)) return;
    HSF.shared.recordLateCloseout({
      route_stop_id: stopId, delivered: delivered, payment_method: method
    }).then(function (r) {
      if (!r || r.error) {
        toast('That did not save. Try again when you have signal.');
        return;
      }
      toast(r.says || 'Recorded. Thank you.');
      loadUnresolvedDays();
      if (!unresolvedDays.list.length) go('home');
    }).catch(function () {
      toast('That did not save. Try again when you have signal.');
    });
  }

  function unresolvedDaysCardHtml() {
    var n = unresolvedDays.list.length;
    if (!n) return '';
    var days = {};
    unresolvedDays.list.forEach(function (u) { days[u.route_date] = true; });
    var dayCount = Object.keys(days).length;
    return '<div class="card card--brand">' +
      '<div class="card-head"><h3>' +
        'Finish ' + n + ' unresolved stop' + (n === 1 ? '' : 's') +
        (dayCount === 1 ? ' from ' + esc(prettyDay(unresolvedDays.list[0].route_date)) : ' from earlier days') +
      '</h3><span class="pill pill--warn">Not recorded</span></div>' +
      '<p class="small muted">HSF has no record of what happened at ' +
        (n === 1 ? 'this customer' : 'these customers') + '. It is a couple of ' +
        'questions each — and if you do not remember something, say so rather ' +
        'than guessing.</p>' +
      btn('FINISH ' + n + ' UNRESOLVED STOP' + (n === 1 ? '' : 'S'), 'goto-unresolved', 'btn--primary') +
      '</div>';
  }

  function prettyDay(iso) {
    try {
      var d = new Date(String(iso) + 'T12:00:00Z');
      return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    } catch (e) { return String(iso); }
  }

  /* Asked once per app start, and again after a closeout is recorded. Silent
     when there is nothing: a driver with a clean record must never see this. */
  function loadUnresolvedDays() {
    try {
      if (practiceState.active || previewMode()) return;
      if (!(window.HSF && HSF.shared && HSF.shared.status)) return;
      var st = HSF.shared.status();
      if (!st || !st.paired) return;
      HSF.shared.getUnresolved().then(function (rows) {
        unresolvedDays = { checked: true, list: rows || [] };
        renderIfIdleSafe();
      }).catch(function () { /* offline: ask again next time */ });
    } catch (e) { /* never block a boot */ }
  }

  Screens.unresolved = function () {
    var list = unresolvedDays.list;
    if (!list.length) {
      return { title: 'Unresolved stops', showBack: true,
        html: '<div class="note note--ok">Nothing is waiting. Everything you have ' +
              'delivered is recorded.</div>' + btn('Back', 'goto-home', 'btn--ghost') };
    }
    return {
      title: 'Unresolved stops', showBack: true,
      html:
        '<div class="note note--info">These are customers from an earlier day ' +
          'where HSF never recorded what happened. Answer what you actually ' +
          'know. <strong>If you do not remember, say so</strong> — a guess is ' +
          'worse than an honest blank.</div>' +
        list.map(function (u) {
          return '<div class="card">' +
            '<div class="card-head"><h3>' + esc(u.customer_name || 'Customer') + '</h3>' +
              '<span class="pill">' + esc(prettyDay(u.route_date)) + '</span></div>' +
            '<dl class="kvlist">' +
              '<div class="kv"><dt>Address</dt><dd>' + esc(u.address || '—') + '</dd></div>' +
              '<div class="kv"><dt>Order</dt><dd>' + esc(u.package || '') + ' ' + esc(u.service || '') + '</dd></div>' +
              (u.reached_the_customer
                ? '<div class="kv"><dt>HSF has</dt><dd>You getting there. Nothing after that.</dd></div>'
                : '<div class="kv"><dt>HSF has</dt><dd>No record of you getting there.</dd></div>') +
            '</dl>' +
            btn('DID THEY GET THE WOOD?', 'closeout-open', 'btn--primary', { id: u.route_stop_id }) +
            '</div>';
        }).join(''),
      actionbar: btn('Back', 'goto-home', 'btn--ghost')
    };
  };

  Screens.home = function () {
    /* A start from before the held route's day is taken back first, so nothing below reads it (4.20.14). */
    retireStaleStart();
    var ahead = routeDayAhead() && !shift.startedAt;
    var done = shift.stops.filter(function (s) { return s.status !== 'PENDING'; }).length;
    var total = shift.stops.length;
    /* A driver already on the road is never sent back to a checklist (DP1). */
    var startDone = startChecklistComplete() || !!shift.startRouteSent;
    var next = nextPendingStop();

    var primary;
    var truth = routeTruthNow();
    if (ahead) {
      /* TOMORROW'S ROUTE, THE NIGHT BEFORE (owner 2026-10-15, card 2026-10-16): what to prepare, nothing to start. */
      primary = nightCardHtml();
    } else if (!shift.startedAt && !truth.hasRoute && !shift.manualMode) {
      /* DEPARTURE MUST NOT OUTRUN ROUTE TRUTH (5.0H.81 Stage A). With no route
         on this phone the morning starts by getting it, automatically when
         there is signal and by a tap when there was none, and never by a
         checklist that would let a driver believe he has one. Running the day
         without a route is a real mode; it is chosen, not fallen into. */
      primary = (truth.syncing
        ? '<div class="note note--info"><strong>GETTING TODAY’S ROUTE…</strong></div>'
        : btn('GET TODAY’S ROUTE', 'route-get', 'btn--primary btn--big')) +
        '<p class="small muted">' + esc(routeMissingWords(truth)) + '</p>' +
        btn('Run today without a route', 'manual-mode', 'btn--quiet btn--sm');
    } else if (!shift.startedAt) {
      primary = btn('START TODAY', 'goto-start', 'btn--primary btn--big');
    } else if (!startDone) {
      primary = btn('Finish start-shift checklist', 'goto-start', 'btn--primary btn--big');
    } else if (!shift.startRouteSent) {
      primary = btn('Start the route', 'start-route-now', 'btn--primary btn--big');
    } else if (next && reloadDue()) {
      /* THE BARN RELOAD IS THE NEXT ACTION (5.0H.18, Gate 4).

         Not the next customer. On a two-load day the truck is empty at this
         point, and "Go to Mrs Alvarez" is an instruction to drive to a driveway
         with nothing to unload. The reload comes first because it is what
         actually happens next. */
      /* USUALLY THE BARN. Sometimes the Operator is bringing the wood out
         instead, and then the driver needs the address, not the barn. One next
         action either way, and no explanation of why it moved — that was an
         owner decision and it is not a driver's problem. */
      var lp = loadPlace(activeLoad());
      primary = lp
        ? btn('GO TO RELOAD — ' + esc(String(lp.name).toUpperCase()),
            'goto-load', 'btn--primary btn--big', { id: activeLoad() })
        : btn('BACK TO THE BARN — ' + esc(loadLabel(activeLoad())).toUpperCase(),
            'goto-load', 'btn--primary btn--big', { id: activeLoad() });
    } else if (next && loadCount() > 1 && !loadConfirmed(activeLoad())) {
      primary = btn('LOAD THE TRUCK — ' + esc(loadLabel(activeLoad())).toUpperCase(),
        'goto-load', 'btn--primary btn--big', { id: activeLoad() });
    } else if (next && loadCount() > 1 && !loadState(activeLoad()).leftBarnAt) {
      /* LOADED AND STILL AT THE BARN (DP1). The next thing that happens is the truck leaving, and
         GO is what records it; "Go to <customer>" here skipped the departure entirely. */
      primary = btn('GO', 'load-left-barn', 'btn--primary btn--big', { id: activeLoad() });
    } else if (next) {
      primary = btn('Go to ' + esc(next.name || 'next stop'), 'goto-stop', 'btn--primary btn--big', { id: next.id });
    } else if (total > 0) {
      primary = btn('End route', 'goto-endroute', 'btn--primary btn--big');
    } else {
      primary = btn('Add your first stop', 'add-stop', 'btn--primary btn--big');
    }

    /* ONE STATUS LINE (5.0H.51, Parts 12–19).
     *
     * Offline readiness and location sharing are both infrastructure. When they
     * are healthy the driver needs a tick, not two hero cards and four
     * paragraphs; when one is broken it needs to be impossible to miss.
     *
     * The location half renders exactly one state, computed by
     * `driver-location.mjs`. A screenshot once showed LOCATION SHARING ON, a
     * permission-denied warning and a TURN OFF SHARING button on the same card;
     * that cannot recur, because there is now one answer and this renders it.
     *
     * TURNING SHARING OFF IS NOT A ROUTE ACTION. It starts and stops with the
     * work. The manual control lives in Settings, where a privacy decision
     * belongs, rather than sitting under the driver's thumb all morning. */
    function statusLineHtml() {
      var bits = [];

      /* NO SIGNAL, SAID OUT LOUD (5.0H.52, Part 20).
       *
       * The SOP now tells drivers that no signal is not a problem and that
       * everything sends itself later. The app was not holding up its end: the
       * only thing on this screen was "Offline ready", which means the app is
       * CAPABLE of working offline — a completely different claim, and one that
       * reads as reassurance to somebody wondering why nothing is happening.
       *
       * So when the phone genuinely has no connection it says so, calmly, and
       * says the thing that matters: keep working. */
      var online = true;
      try { online = navigator.onLine !== false; } catch (e) { online = true; }
      if (!online) {
        bits.push('<span class="stat stat--attention">No signal — keep working</span>');
      } else if (offlineState.checked && offlineState.ready) {
        bits.push('<span class="stat stat--ok">Offline ready</span>');
      } else if (offlineState.checked) {
        bits.push('<span class="stat stat--bad">NOT READY FOR OFFLINE</span>');
      }

      var st = null;
      try { st = window.HSF && HSF.shared && HSF.shared.locationState
        ? HSF.shared.locationState() : null; } catch (e) { st = null; }
      var sit = st && st.situation;
      if (sit && sit.code !== 'OFF') {
        bits.push('<span class="stat stat--' + esc(sit.tone) + '">' +
          esc(sit.headline) + (sit.detail && sit.tone === 'ok'
            ? ' <span class="muted">' + esc(sit.detail) + '</span>' : '') + '</span>');
      }

      var out = bits.length ? '<div class="statline">' + bits.join('') + '</div>' : '';

      /* A state that needs the driver to DO something gets its own line and its
         own button. Nothing else on this screen does. */
      if (sit && sit.action) {
        out += '<div class="locneed">' +
          '<strong>' + esc(sit.headline) + '</strong>' +
          (sit.detail ? '<p class="small mb0">' + esc(sit.detail) + '</p>' : '') +
          '<div class="rowcard-actions">' +
            btn(sit.action.label, sit.action.act, 'btn--primary btn--sm') +
          '</div>' +
        '</div>';
      } else if (sit && sit.tone === 'attention' && sit.detail) {
        out += '<p class="small muted mb0">' + esc(sit.detail) + '</p>';
      }
      return out;
    }

    var shiftCard = '';
    if (shift.startedAt) {
      /* THE ANSWER, NOT THE TABLE (5.0H.51, Part 18). Four labelled rows used
         half a phone screen to say what one line says: who, how far through,
         which load. */
      var shiftBits = [done + ' of ' + total + ' stops'];
      if (loadCount() > 1) {
        shiftBits.push(esc(loadLabel(activeLoad())) + (reloadDue() ? ' · reload due' : ''));
      }
      shiftCard =
        '<div class="shiftline">' +
          '<div class="shiftline-who"><strong>' + esc(shift.driverName || 'Driver') + '</strong>' +
            (startDone ? '' : ' <span class="pill pill--warn">Checklist open</span>') + '</div>' +
          '<div class="shiftline-sub">' + shiftBits.join(' · ') + '</div>' +
          statusLineHtml() +
        '</div>';
    }

    return {
      title: 'High School Firewood',
      showBack: false,
      html:
        /* ONE NEXT ACTION (5.0H.51, Parts 15–18).
         *
         * This screen used to open with three hero cards — OFFLINE READY, the
         * whole price standards table, and a four-row CURRENT SHIFT — before
         * the driver could see the only thing they were there to do. A teenager
         * at the barn at seven in the morning does not need the Freshman price
         * in order to load a truck; the standards live in SOP reference, where
         * a price question is actually asked.
         *
         * Above the action now: who they are, how far through, and one status
         * line. Healthy infrastructure is a tick. Only a broken state is loud. */
        '<div class="pill-row" style="justify-content:center;margin-bottom:10px"><span class="pill pill--brand">DRIVER</span></div>' +
        (offlineState.checked && !offlineState.ready ? offlineStripHtml() : '') +
        unresolvedDaysCardHtml() +
        resumeCardHtml() +
        outboxNoteHtml() +
        pendingPhotoNoteHtml() +
        shiftCard +
        (shift.startedAt ? '' : statusLineHtml()) +
        primary +
        /* driver-push-1: only while alerts are off and he can turn them on (alertsCardHtml). Below the one next
           action, never above it. */
        alertsCardHtml() +
        '<h2 class="h" style="margin-top:22px">Everything else</h2>' +
        '<div class="hubgrid">' +
          /* THE NIGHT-BEFORE SCREEN IS A FIRST-CLASS DESTINATION (5.0H.81).
             It used to hang off the start-shift checklist only, which a driver
             with no route can no longer open — and the night before is exactly
             when he needs it. */
          btn('Ready for tomorrow<small>Route &amp; offline check</small>', 'goto-checkapp', 'btn--ghost') +
          /* WHEN HE CAN WORK (LC1). Down here on purpose. It is not the next
             action on a Saturday morning, and it must never compete with the
             one thing this screen exists to say — but it is the only way HSF
             finds out he is free, so it is a destination of its own rather
             than something buried in Settings. */
          btn('When I can work<small>Tell HSF your days</small>', 'goto-availability', 'btn--ghost') +
          btn('Stops<small>' + (ahead
            ? esc(routeDayName(heldRouteDate())) + ': ' + total + ' stop' + (total === 1 ? '' : 's')
            : done + ' of ' + total + ' done') + '</small>', 'goto-stops', 'btn--ghost') +
          (loadCount() > 1
            ? btn('This load<small>' + esc(loadLabel(activeLoad())) + '</small>', 'goto-load', 'btn--ghost',
                { id: activeLoad() })
            : '') +
          btn('Before you leave<small>Departure checklist</small>', 'goto-readiness', 'btn--ghost') +
          btn('SOP reference<small>Search offline</small>', 'goto-reference', 'btn--ghost') +
          btn('Custom order<small>Calculator</small>', 'goto-calculator', 'btn--ghost') +
          btn('Call operator<small>Exceptions</small>', 'goto-operator', 'btn--ghost') +
          btn('Resources<small>Photos &amp; QRs</small>', 'goto-resources', 'btn--ghost') +
          btn('Outbox<small id="hubObCount">Pending messages</small>', 'goto-outbox', 'btn--ghost') +
          btn('Practice Mode<small>Training runs</small>', 'goto-practice', 'btn--ghost') +
          btn('Settings<small>Offline &amp; setup</small>', 'goto-setup', 'btn--ghost') +
        '</div>' +
        (shift.startedAt ? '<div style="margin-top:22px">' + btn('End route and close out', 'goto-endroute', 'btn--dark') + '</div>' : '')
    };
  };

  /* ---------- Start shift checklist ---------- */

  function startChecklistApplicable(item) {
    /* The SOP conditions the Zelle item on "once configured". */
    if (item.id === 'zelle' && !settings.zelleRecipient) return false;
    return true;
  }

  /* THE PHONE ANSWERS FOR ITS OWN FILES (FR1 Part 3, 2026-09-25).

     "Package photos available offline", the two QR items and "ZELLE QR READY"
     asked a driver to tick a box vouching for a cache he cannot see. HSF can
     see it: OFFLINE READY checks every one of those images in the generation
     the phone boots. So those four are not the driver's to confirm; the screen
     shows what the phone found instead (a tick, or FIX BEFORE LEAVING WI-FI
     with the one thing to tap).

     They no longer count toward the checklist being done, in either
     direction: ticking them never made anything truer, and a phone that is
     short of a photo must not trap a driver at a barn with no signal on a
     checklist he cannot finish. The departure checklist's OFFLINE_MEDIA item
     is where offline readiness gates leaving, from the same truth. */
  var SYSTEM_START_ITEMS = ['photos', 'reviewqr', 'venmoqr', 'zelle'];
  function isSystemStartItem(item) { return SYSTEM_START_ITEMS.indexOf(item && item.id) !== -1; }

  /* ASKED ONCE (DP1, 2026-09-30).

     The morning used to ask the same things twice: a 16-item start checklist on this phone, then
     an 11-item departure checklist on the server, and 8 of the 11 were the start items again
     (fuel, phone, water, gloves and boots, wheelbarrow, straps, blower or broom, weather gear, and
     the shirt and meter the barn part asked about). Measured on 2026-09-30: 17 taps, then 21.

     The server list is the record the Operator reads and the gate on leaving, so it is the one
     that is asked. A start item with a `departure` key is the same fact as that server item, so
     this phone does not ask it; it draws the server item in its place, once, here. What is left on
     the phone's own list is only what the server has no item for (clean-shaven, the load stacked
     and strapped). A phone that is not paired has no server list and keeps the whole SOP list, as
     it always did. */
  function departureListOn() {
    try {
      return !!(window.HSF && HSF.shared && HSF.shared.enabled && HSF.shared.enabled() &&
        HSF.shared.readinessOrLocal);
    } catch (e) { return false; }
  }
  function isDepartureStartItem(item) { return !!(item && item.departure) && departureListOn(); }
  function localStartItems() {
    return SOP.START_CHECKLIST.filter(function (i) {
      return startChecklistApplicable(i) && !isSystemStartItem(i) && !isDepartureStartItem(i);
    });
  }
  /* The SOP's own warning for a departure item, where it has one (no strap, no route). */
  function departureHint(key) {
    var hit = SOP.START_CHECKLIST.filter(function (i) { return i.departure === key && i.required && i.hint; })[0];
    return hit ? hit.hint : '';
  }
  var DEPARTURE_AT_BARN = { HSF_SHIRT: 1, MOISTURE_METER: 1, LOCATION: 1, WHEELBARROW: 1, STRAPS: 1 };
  /* IN MY TRUCK RIGHT NOW (owner 2026-10-17). The wheelbarrow and the strap are asked fresh at the barn, in
     START TODAY's red block, and a tick counts only on the business day it was made: one from last night
     (on the server list, or on this phone) is not an answer this morning. The server judges the same
     (readiness.mjs today_only). Both days are read from instants, so a suite that pretends "today" is a
     fixture Saturday still compares a tap with the moment it is now. */
  var BARN_NOW = { WHEELBARROW: 1, STRAPS: 1 };
  function saidToday(at) {
    var t = Date.parse(at || '');
    if (!isFinite(t)) return true;
    return HSFBusinessDate.today(t) >= HSFBusinessDate.today(Date.now());
  }
  /* A reported problem is an answer: the Operator has it, and the gate on leaving still refuses. */
  function departureAnswered(item) {
    var st = item && item.state;
    if (st === 'CONFIRMED' && (item.today_only || BARN_NOW[item.key]) && !saidToday(item.confirmed_at)) return false;
    return st === 'CONFIRMED' || st === 'NOT_APPLICABLE' || st === 'PROBLEM';
  }
  /* The same rule for a phone with no server list: a `today` SOP item is ticked with the day it was ticked.
     A plain `true` is a day started on an older build (legacyStartComplete), which this build never writes. */
  function localTicked(item) {
    var v = shift.startChecklist[item.id];
    if (!item.today || v === true) return !!v;
    return typeof v === 'string' && v === HSFBusinessDate.today(Date.now());
  }

  /* A day started on an older build ticked every item on the whole SOP list. That is still a
     finished checklist; nothing is asked again after the update. */
  function legacyStartComplete() {
    return SOP.START_CHECKLIST.every(function (item) {
      if (!startChecklistApplicable(item) || isSystemStartItem(item)) return true;
      return localTicked(item);
    });
  }

  function startChecklistRemaining() {
    var n = localStartItems().filter(function (i) { return !localTicked(i); }).length;
    if (!departureListOn()) return n;
    var rd = readinessData();
    if (!rd) return n + 1;
    return n + (rd.items || []).filter(function (i) {
      return !i.system && !i.optional && !departureAnswered(i);
    }).length;
  }

  function startChecklistComplete() {
    if (legacyStartComplete()) return true;
    if (departureListOn() && !readinessData()) return false;
    return startChecklistRemaining() === 0;
  }

  /* The server's departure items for one part of the morning, drawn as the same tick rows the
     SOP list uses. Tapping one records it on the server list (local first, queued with no signal),
     so the departure screen shows it done and never asks again. */
  function departureRowsHtml(stage) {
    if (!departureListOn()) return '';
    var rd = readinessData();
    if (!rd) return '<div class="note small">Checking the list with HSF\u2026</div>';
    var date = readinessDate(), routeId = readinessRouteId();
    return (rd.items || []).filter(function (i) {
      /* The wheelbarrow and the strap are drawn once, in the red block (barnGearHtml). */
      return !i.system && !BARN_NOW[i.key] && ((DEPARTURE_AT_BARN[i.key] ? 'barn' : 'pre') === stage);
    }).map(function (i) {
      var problem = i.state === 'PROBLEM';
      return checkRow(i.key, i.label + (problem ? ' \u2014 PROBLEM REPORTED' : ''),
        departureAnswered(i), 'rdy-toggle', {
          required: !i.optional && !!departureHint(i.key),
          hint: departureHint(i.key) || (i.optional ? 'Only if needed today.' : ''),
          data: { date: date, route: routeId }
        });
    }).join('');
  }

  /* WHEELBARROW AND STRAP, IN THE TRUCK, RIGHT NOW (owner 2026-10-17). The first thing on START TODAY, big
     and red, under the owner's words: two rows on HSF's departure list (WHEELBARROW, STRAPS: Lyle sees them),
     or on this phone's own list when it has none. Separate from the night-before YOU BRING ticks, which do
     not count here, and the route does not start without both (startChecklistComplete). */
  function barnGearHtml() {
    var y = (window.HSF && HSF.YOU_BRING) || {};
    var rows;
    if (departureListOn()) {
      var rd = readinessData();
      if (!rd) return '';
      var date = readinessDate(), routeId = readinessRouteId();
      rows = (rd.items || []).filter(function (i) { return !!BARN_NOW[i.key]; }).map(function (i) {
        return checkRow(i.key, i.label + (i.state === 'PROBLEM' ? ' \u2014 PROBLEM REPORTED' : ''),
          departureAnswered(i), 'rdy-toggle', { required: true, hint: departureHint(i.key), data: { date: date, route: routeId } });
      }).join('');
    } else {
      rows = SOP.START_CHECKLIST.filter(function (i) { return !!i.today; }).map(function (i) {
        return checkRow(i.id, i.text, localTicked(i), 'toggle-start', { required: true, hint: i.hint });
      }).join('');
    }
    if (!rows) return '';
    return '<div class="gear-must gear-must--barn" data-gear="barn">' +
      (y.must ? gearMustLine(y.must) : '') + rows + '</div>';
  }

  /* One verified fact, drawn the same way everywhere: a tick with what HSF
     checked, or FIX BEFORE LEAVING WI-FI with exactly one thing to do. */
  function systemTruthCard(key, ok, okLabel, words, actLabel, act) {
    if (ok) {
      return '<div class="card" data-system-item="' + esc(key) + '" data-system-ok="1" style="margin-bottom:8px">' +
        '<div class="card-head"><h3>\u2713 ' + esc(okLabel) + '</h3>' +
          '<span class="pill pill--ok">CHECKED BY HSF</span></div>' +
        (words ? '<p class="small muted mb0">' + esc(words) + '</p>' : '') + '</div>';
    }
    return '<div class="card card--brand" data-system-item="' + esc(key) + '" data-system-ok="0" style="margin-bottom:8px">' +
      '<div class="card-head"><h3>FIX BEFORE LEAVING WI-FI</h3>' +
        '<span class="pill pill--warn">' + esc(okLabel) + '</span></div>' +
      (words ? '<p class="small mb0"><strong>' + esc(words) + '</strong></p>' : '') +
      (act ? btn(actLabel, act, 'btn--primary btn--sm') : '') + '</div>';
  }

  function missingWords(list) {
    var labels = (list || []).map(function (m) { return (m && (m.label || m.url)) || String(m); });
    if (!labels.length) return 'Some app files are not saved on this phone yet.';
    return 'Not saved on this phone yet: ' + labels.slice(0, 3).join(', ') +
      (labels.length > 3 ? ' and ' + (labels.length - 3) + ' more' : '') + '.';
  }

  /* ROUTE DOWNLOADED and OFFLINE READY, as the phone found them. */
  function startSystemTruthHtml() {
    var t = routeTruthNow();
    var routeCard = '';
    if (t.hasRoute) {
      routeCard = systemTruthCard('ROUTE', true, 'ROUTE DOWNLOADED',
        t.stops + ' stop' + (t.stops === 1 ? '' : 's') + ' on this phone.');
    } else if (!shift.manualMode) {
      routeCard = systemTruthCard('ROUTE', false, 'ROUTE DOWNLOADED', routeMissingWords(t),
        'GET TODAY\u2019S ROUTE', t.syncing ? '' : 'route-get');
    }
    var offCard;
    if (!offlineState.checked) {
      offCard = '<div class="card" data-system-item="OFFLINE" style="margin-bottom:8px">' +
        '<p class="small muted mb0">Checking what this phone has saved\u2026</p></div>';
    } else if (offlineState.ready) {
      offCard = systemTruthCard('OFFLINE', true, 'OFFLINE READY',
        'Package photos, the review, Venmo and Zelle QR codes, and the app are saved on this phone.');
    } else {
      offCard = systemTruthCard('OFFLINE', false, 'OFFLINE READY', missingWords(offlineState.missing),
        'PREPARE FOR OFFLINE USE', 'prepare-offline');
    }
    return routeCard + offCard;
  }

  Screens.start = function () {
    var complete = startChecklistComplete();
    var remaining = startChecklistRemaining();
    /* The one list needs HSF's copy (or the phone's own when there is no signal). */
    if (departureListOn() && HSF.shared.readinessState && !HSF.shared.readinessState() &&
        HSF.shared.loadReadiness) {
      HSF.shared.loadReadiness(readinessDate());
    }

    var rowFor = function (item) {
      if (!startChecklistApplicable(item)) {
        return '<button type="button" class="check" aria-pressed="false" disabled style="opacity:.5">' +
          '<span class="check-box" aria-hidden="true">&#10003;</span>' +
          '<span class="check-txt"><span class="strike">' + esc(item.text) + '</span>' +
          '<small>Not applicable yet. No Zelle recipient is configured in Settings.</small></span></button>';
      }
      return checkRow(item.id, item.text, localTicked(item), 'toggle-start', {
        required: item.required, hint: item.hint, needsNet: item.needsNet
      });
    };
    var stageDone = function (stage) {
      var local = SOP.START_CHECKLIST.every(function (i) {
        return (i.stage || 'barn') !== stage || !startChecklistApplicable(i) || isSystemStartItem(i) ||
          isDepartureStartItem(i) || localTicked(i);
      });
      if (!local || !departureListOn()) return local;
      var rd = readinessData();
      return !!rd && (rd.items || []).every(function (i) {
        return i.system || i.optional || (DEPARTURE_AT_BARN[i.key] ? 'barn' : 'pre') !== stage ||
          departureAnswered(i);
      });
    };
    var preDone = stageDone('pre');
    var rows =
      '<h2 class="h" style="margin-top:18px">1. Before you go to the barn' +
        (preDone ? ' <span class="pill pill--ok">Done</span>' : '') + '</h2>' +
      '<p class="small muted">Do these at home, before you drive over. Already checked earlier today? They stay checked.</p>' +
      SOP.START_CHECKLIST.filter(function (i) {
        return (i.stage || 'barn') === 'pre' && !isDepartureStartItem(i);
      }).map(rowFor).join('') +
      departureRowsHtml('pre') +
      '<h2 class="h" style="margin-top:22px">2. At the barn / before departure</h2>' +
      '<p class="small muted">With the Operator, at the load point.</p>' +
      startSystemTruthHtml() +
      SOP.START_CHECKLIST.filter(function (i) {
        return (i.stage || 'barn') !== 'pre' && !isSystemStartItem(i) && !isDepartureStartItem(i) && !i.today;
      }).map(rowFor).join('') +
      departureRowsHtml('barn') +
      (departureListOn()
        ? btn('Something missing or broken? Tell the Operator', 'goto-readiness', 'btn--quiet btn--sm')
        : '');

    return {
      title: 'Start shift',
      showBack: true,
      html:
        standardsHtml() +
        '<div class="card' + (shift.truckConfirmed ? '' : ' card--brand') + '">' +
          '<div class="card-head"><h3>Current truck</h3>' +
            (shift.truckConfirmed ? '<span class="pill pill--ok">Confirmed</span>' : '<span class="pill pill--brand">Confirm it</span>') + '</div>' +
          '<p class="lead" style="font-size:18px">' + esc(truckLabel()) + '</p>' +
          (truckUsable()
            ? (shift.truckConfirmed ? '' : btn('TAP TO CONFIRM: THIS IS MY TRUCK', 'truck-confirm', 'btn--primary'))
            : '<div class="note note--warn small">No usable truck profile. Set it up before the route.</div>') +
          btn('Change truck', 'goto-truck', 'btn--quiet btn--sm') +
        '</div>' +
        '<div class="card">' +
          '<h2 class="h">Offline & weather</h2>' +
          offlineStripHtml() +
          /* WRAPS AT LARGE TEXT (5.0H.81). Three buttons in a fixed row fit at
             100% and pushed the page 80px sideways at 200%, which is the size
             a driver at seven in the morning actually uses. */
          '<div class="btn-row btn-row--wrap">' +
            btn('PREPARE FOR OFFLINE USE', 'prepare-offline', 'btn--dark btn--sm') +
            btn('CHECK OFFLINE RESOURCES', 'goto-offlinetest', 'btn--primary btn--sm') +
            /* THE ONE THAT ANSWERS THE WHOLE QUESTION (5.0H.78). The two above
               each check a piece; this runs the same verdict the Operator
               reads and says, in one sentence, whether this phone will run the
               route with no signal. */
            btn('READY FOR TOMORROW', 'goto-checkapp', 'btn--ghost btn--sm') +
          '</div>' +
          extLinkAction('CHECK WEATHER ' + netTag('Needs signal'), 'https://weather.com', 'btn--ghost btn--sm') +
          '<p class="small muted mb0">On iPhone, the built-in <strong>Apple Weather</strong> app is the preferred way to check manually — the button above is a reliable web fallback. Once checked, weather never blocks the route offline.</p>' +
        '</div>' +
        barnGearHtml() +
        (!complete
          ? '<div class="note note--warn">' + remaining + ' item' + (remaining === 1 ? '' : 's') + ' left to confirm.</div>'
          : (offlineState.checked && !offlineState.ready
              ? '<div class="note note--warn"><strong>Your checks are done.</strong> This phone is not offline ready yet: fix it before you leave Wi-Fi (below).</div>'
              : '<div class="note note--ok"><strong>Ready to roll.</strong> The Operator sees you off at the barn — no start text needed. Your first customer ETA text covers the rest.</div>')) +
        rows +
        /* GATE 5: the checklist that actually gates leaving, above the optional
           one, because a driver reads down and the required thing comes first. */
        (function () {
          var t = routeTruthNow();
          /* THE CHECKLIST COMES AFTER THE ROUTE (5.0H.81). On 2026-09-12 every
             departure item was ticked against a route that did not exist. */
          if (!t.hasRoute && !shift.manualMode) {
            return '<div class="card card--brand">' +
              '<div class="card-head"><h3>Today’s route is not on this phone</h3>' +
                '<span class="pill pill--warn">NEEDED FIRST</span></div>' +
              '<p class="small muted">' + esc(routeMissingWords(t)) + '</p>' +
              btn(t.syncing ? 'GETTING TODAY’S ROUTE…' : 'GET TODAY’S ROUTE', 'route-get',
                  'btn--primary', null, !!t.syncing) +
            '</div>';
          }
          var rd = readinessData();
          var ready = !!(rd && rd.ready);
          var gone = !!(rd && rd.departed);
          /* ONE LIST (DP1). The departure items are the rows above; a second card sending the
             driver to answer them again is the duplicate this pass removed. Only the fact that
             he has left is worth a line here. */
          if (departureListOn()) {
            return gone
              ? '<div class="note note--ok"><strong>You left the barn at ' +
                  esc(fmtClock(rd.departed_at) || '\u2014') + '.</strong></div>'
              : '';
          }
          return '<div class="card' + (ready || gone ? '' : ' card--brand') + '">' +
            '<div class="card-head"><h3>Before you leave the barn</h3>' +
              (gone ? '<span class="pill pill--ok">Left</span>'
                    : (ready ? '<span class="pill pill--ok">Ready</span>'
                             : '<span class="pill pill--brand">Required</span>')) + '</div>' +
            '<p class="small muted mb0">' +
              (rd
                ? (gone ? 'You left at ' + esc(fmtClock(rd.departed_at) || '—') + '.'
                        : (ready ? 'Everything required is confirmed.'
                                 : (rd.missing || []).length + ' thing(s) still to confirm.'))
                : 'Fuel, phone, gloves, wheelbarrow, straps — and the HSF property ' +
                  'that has to come back.') +
            '</p>' +
            btn(gone ? 'See the checklist' : 'OPEN THE DEPARTURE CHECKLIST',
              'goto-readiness', ready || gone ? 'btn--ghost btn--sm' : 'btn--primary') +
          '</div>';
        })() +
        /* 5.0H.81E: the barn count follows the engine. A NO COUNT load offers no
           counter anywhere; a COUNT load names its one total target. */
        (function () {
          var n0 = activeLoad();
          var ev = barnEventFor(n0);
          if (ev && ev.count === 'NO_COUNT') {
            return '<div class="card"><div class="card-head"><h3>' + esc(loadLabel(n0)) +
              '</h3><span class="pill">NO COUNT</span></div>' +
              '<p class="small muted mb0">Fill the truck. You come back for more wood later.</p>' +
              btn('LOAD THE TRUCK', 'goto-load', 'btn--ghost btn--sm', { id: n0 }) + '</div>';
          }
          /* 5.0H.81F: the count happens on the load screen, the one counter. */
          if (ev && ev.count === 'COUNT' && loadHasFill(n0)) {
            /* FILL MY SPACE (0082): no piece target — never "load exactly the estimate". */
            return '<div class="card" data-fill-load="' + n0 + '"><div class="card-head"><h3>' + esc(loadLabel(n0)) +
              '</h3><span class="pill">FILL MY SPACE</span></div>' +
              '<p class="small mb0"><strong>' + esc(FILL_LOAD_WORDS) + '</strong></p>' +
              btn('OPEN THE FINAL LOAD', 'goto-load', 'btn--ghost btn--sm', { id: n0 }) + '</div>';
          }
          if (ev && ev.count === 'COUNT') {
            var t0 = plannedPiecesNeeded();
            return '<div class="card"><div class="card-head"><h3>' + esc(loadLabel(n0)) +
              '</h3><span class="pill">' + (t0 ? 'COUNT ' + t0 : 'COUNT') + '</span></div>' +
              '<p class="small muted mb0">Your last load of the day. Count it once, as one total.</p>' +
              btn('COUNT FINAL LOAD', 'goto-load', 'btn--ghost btn--sm', { id: n0 }) + '</div>';
          }
          var target = plannedPiecesNeeded();
          return '<div class="card">' +
            '<div class="card-head"><h3>' + (target ? 'Final delivery load' : 'Optional load check') +
              '</h3><span class="pill">' + (target ? 'COUNT ' + target : 'OPTIONAL') + '</span></div>' +
            '<p class="small muted mb0">Count what actually goes on the truck at the barn. ' +
              'Useful, never required — <strong>the route can start without it</strong>.</p>' +
            btn('OPTIONAL LOAD CHECK', 'goto-loadcheck', 'btn--ghost btn--sm') +
          '</div>';
        })() +
        btn('Starting away from the barn? Send a start notice', 'goto-startroute', 'btn--quiet btn--sm'),
      actionbar: (function () {
        var t = routeTruthNow();
        var haveRoute = t.hasRoute || !!shift.manualMode;
        /* GO IS THE DEPARTURE (DP1). On a day with a reload the truck is loaded next, and the
           load's GO records leaving; on a one-load day this button is the moment the truck
           leaves, and it records it. Either way one tap, one departure. */
        return btn(
          !haveRoute ? 'Get today’s route first' :
          !shift.truckConfirmed ? 'Confirm your truck first' :
          (complete ? (loadCount() > 1 ? 'LOAD THE TRUCK' : 'START THE ROUTE') : 'Confirm every item first'),
          'start-route-now', 'btn--primary', null, !(complete && shift.truckConfirmed && haveRoute));
      })()
    };
  };

  /* ---------- LEAVING THE BARN, AND COMING BACK (Gate 5) ----------

     THE DEFECT THIS FIXES. `/api/driver/readiness` was built in 5.0H.16, the
     Driver app grew `rdy-confirm`, `rdy-problem`, `rdy-leave` and `rdy-return`
     handlers, and the Operator got a readiness column — and no screen in this
     app ever emitted one of those buttons. Four actions no control could reach.
     It is the same failure the approve button had in 5.0H.4 and the
     acknowledgment block had in 5.0H.5: a renderer nothing calls is not a
     feature, and the tests passed the whole time because the handlers existed.

     What the screen has to do, and what it must refuse to do:

       CONFIRM ITEM BY ITEM, with the reason each one matters, because a driver
       at 7am should not be reading a wall of text.

       FAIL CLOSED ON LEAVING. LEAVE THE BARN is disabled until the required
       items are confirmed, and the refusal names the item rather than saying
       "complete the checklist".

       SAY WHOSE IT IS. HSF property is tracked by name, so a shirt and a
       moisture meter come back to a person rather than to nobody.

       NEVER BLOCK ON THE NETWORK. Confirmations go to the server, and the
       screen states its own sync state honestly instead of pretending. */

  var lastSystemCheckAt = 0;
  function readinessData() {
    try {
      /* DP1: the list a paired phone can draw with no fetch at all (HSF's answer, else the copy
         from the night before, else the list itself), with this phone's own answers on top. */
      if (departureListOn()) return HSF.shared.readinessOrLocal(readinessDate());
      if (window.HSF && HSF.shared && HSF.shared.readinessState) {
        return HSF.shared.readinessState();
      }
    } catch (e) { /* never let a status read break the screen */ }
    return null;
  }

  function readinessDate() {
    var r = routeShape();
    /* Georgia's date. A driver closing out at 8:30pm was asking the server
       about tomorrow (5.0H.71). */
    return r.routeDate || r.route_date || HSFBusinessDate.today();
  }

  function readinessRouteId() {
    var r = routeShape();
    return r.route_id || r.routeId || '';
  }

  Screens.readiness = function (phaseParam) {
    var data = readinessData();
    var phase = (phaseParam === 'return') ? 'RETURN' : 'DEPARTURE';
    var date = readinessDate();
    var routeId = readinessRouteId();

    if (!data) {
      /* Asked for, not yet answered. Said plainly rather than shown as an
         empty checklist a driver might tick nothing on and believe they are
         ready. */
      if (window.HSF && HSF.shared && HSF.shared.loadReadiness) HSF.shared.loadReadiness(date);
      return {
        title: phase === 'RETURN' ? 'Back at the barn' : 'Before you leave',
        showBack: true,
        html: '<div class="note">Checking with the Operator…</div>' +
          '<div class="note note--warn small">If this does not fill in, you have no ' +
          'signal. The checklist is a shared record — it needs one bar, once.</div>' +
          btn('Try again', 'rdy-refresh', 'btn--ghost')
      };
    }

    var items = phase === 'RETURN' ? (data.return_items || []) : (data.items || []);

    /* THE RETURN READS THE RETURN, NOT THE DEPARTURE (5.0H.18).

       The HSF shirt and the moisture meter are on both checklists, and the
       readiness row is keyed by item alone. Reading the departure state to draw
       the return list therefore showed both as already handed back the moment
       the driver confirmed that morning that they HAD them. A ticked box next
       to a meter still in the truck is precisely what the custody tracking
       exists to stop, so each list is drawn from its own phase's state. */
    var byKey = {};
    items.forEach(function (i) { byKey[i.key] = i; });

    /* THE TWO ITEMS HSF CHECKS ITSELF ARE NOT QUESTIONS (FR1 Part 3).

       OFFLINE_MEDIA and LOAD_CHECKED arrive marked `system`. The phone has
       confirmed them from real state since P2, but this screen still drew an
       I HAVE IT button beside them, so a driver could vouch for a cache he
       cannot see and a manifest he never compared. Now the row shows what the
       check found right now: a tick, or FIX BEFORE LEAVING WI-FI and the one
       button that fixes it. There is nothing to tap to claim it. */
    var sysChecks = null;
    try { sysChecks = HSF.shared.systemChecks ? HSF.shared.systemChecks() : null; } catch (e) { sysChecks = null; }
    if (phase !== 'RETURN' && Date.now() - lastSystemCheckAt > 5000) {
      lastSystemCheckAt = Date.now();
      try { if (HSF.shared.runSystemReadiness) HSF.shared.runSystemReadiness(date); } catch (e) { /* fine */ }
    }
    var SYS_ACTION_LABEL = {
      'route-get': 'GET TODAY\u2019S ROUTE',
      'prepare-offline': 'PREPARE FOR OFFLINE USE'
    };
    var systemRowFor = function (item, live) {
      var check = sysChecks ? sysChecks[item.key] : null;
      var confirmed = (live.state || 'PENDING') === 'CONFIRMED';
      /* STILL ASKING is not an answer: draw it as "checking" (or the tick already recorded). */
      if (check && check.pending) check = null;
      /* SYSTEM TRUTH WHEN IT CAN BE VERIFIED, A PERSON WHEN IT CANNOT (FR1 review). With no
         signal or no usable answer from HSF the phone cannot compare the load list, so the driver
         checks the truck against the LOAD screen and says so, instead of meeting a dead end.
         Only ever offered when the check itself says it cannot verify. */
      if (check && check.human && item.key === 'LOAD_CHECKED') {
        if (confirmed) {
          return '<div class="card" data-system-item="' + esc(item.key) + '" data-system-ok="1" style="margin-bottom:8px">' +
            '<div class="card-head"><h3>\u2713 LOAD CHECKED</h3>' +
              '<span class="pill pill--ok">Confirmed</span></div>' +
            '<p class="small muted mb0">You checked the truck against the LOAD screen.</p></div>';
        }
        return '<div class="card" data-system-item="' + esc(item.key) + '" data-system-human="1" style="margin-bottom:8px">' +
          '<div class="card-head"><h3>' + esc(item.label) + '</h3></div>' +
          '<p class="small mb0"><strong>' + esc(check.says) + '</strong></p>' +
          '<p class="small muted mb0">' + esc(check.fix) + '</p>' +
          '<div class="rowcard-actions">' +
            btn('I HAVE IT', 'rdy-confirm', 'btn--primary btn--sm',
              { item: item.key, date: date, route: routeId }) +
            btn('PROBLEM', 'rdy-problem', 'btn--ghost btn--sm',
              { item: item.key, date: date, route: routeId }) +
          '</div></div>';
      }
      /* The current check wins when there is one: a route that changed since
         this morning's tick is not still downloaded. */
      var ok = check ? !!check.ok : confirmed;
      if (!check && !confirmed) {
        return '<div class="card" data-system-item="' + esc(item.key) + '" style="margin-bottom:8px">' +
          '<div class="card-head"><h3>' + esc(item.label) + '</h3></div>' +
          '<p class="small muted mb0">HSF is checking this phone\u2026</p></div>';
      }
      if (item.key === 'OFFLINE_MEDIA') {
        var routeOk = check ? !!check.route_ok : confirmed;
        if (ok) {
          return systemTruthCard('ROUTE', true, 'ROUTE DOWNLOADED', '') +
            systemTruthCard('OFFLINE_MEDIA', true, 'OFFLINE READY',
              'Package photos and payment and review codes are saved on this phone.');
        }
        return (routeOk ? systemTruthCard('ROUTE', true, 'ROUTE DOWNLOADED', '') : '') +
          systemTruthCard('OFFLINE_MEDIA', false, routeOk ? 'OFFLINE READY' : 'ROUTE DOWNLOADED',
            check ? check.says : '', SYS_ACTION_LABEL[check && check.action] || '',
            check && check.action && SYS_ACTION_LABEL[check.action] ? check.action : '');
      }
      if (ok) return systemTruthCard(item.key, true, 'LOAD LIST MATCHES THE ROUTE', check ? check.says : '');
      return systemTruthCard(item.key, false, 'LOAD LIST MATCHES THE ROUTE', check ? check.says : '',
        SYS_ACTION_LABEL[check && check.action] || '',
        check && check.action && SYS_ACTION_LABEL[check.action] ? check.action : '');
    };

    var rowFor = function (item) {
      var live = byKey[item.key] || item;
      if (item.system && phase !== 'RETURN') return systemRowFor(item, live);
      var state = live.state || 'PENDING';
      var done = state === 'CONFIRMED';
      var problem = state === 'PROBLEM';
      var mine = item.ownership === 'HSF_OWNED';
      return '<div class="card' + (problem ? ' card--warn' : '') + '" style="margin-bottom:8px">' +
        '<div class="card-head"><h3>' + esc(item.label) + '</h3>' +
          (mine ? '<span class="pill">HSF PROPERTY</span>' : '') +
          (item.optional ? '<span class="pill">OPTIONAL</span>' : '') +
          (done ? '<span class="pill pill--ok">Confirmed</span>'
                : (problem ? '<span class="pill pill--warn">Problem</span>' : '')) +
        '</div>' +
        (item.why ? '<p class="small muted mb0">' + esc(item.why) + '</p>' : '') +
        (live.note ? '<p class="small">' + esc(live.note) + '</p>' : '') +
        (done ? '' :
          '<div class="rowcard-actions">' +
            btn(phase === 'RETURN' ? 'RETURNED' : 'I HAVE IT',
              phase === 'RETURN' ? 'rdy-return' : 'rdy-confirm', 'btn--primary btn--sm',
              { item: item.key, date: date, route: routeId }) +
            btn('PROBLEM', 'rdy-problem', 'btn--ghost btn--sm',
              { item: item.key, date: date, route: routeId, phase: phase }) +
          '</div>') +
      '</div>';
    };

    var missing = (data.missing || []);
    var canLeave = !!data.ready && !!routeId;
    /* DEPARTURE IS ALWAYS RECORDABLE (owner rule, OS1). The checklist can refuse to bless a
       departure; it must not erase one. FR1 offered LEAVE ANYWAY only when everything left was
       a system check, so a driver with the fuel box unticked who drove anyway had no way to
       record leaving, which is 9/19 again. Now any outstanding list (physical items and
       reported problems included) can be left with, deliberately, through a confirm that names
       what is missing; the server records the time and the list as its own audited event. */
    var outstandingNames = missing.map(function (m) { return m.label; })
      .concat((data.problems || []).map(function (p) { return p.label + ' (problem)'; }));

    var status = window.HSF && HSF.shared && HSF.shared.status ? '' : '';
    var syncNote = '';
    try {
      var st = HSF.shared.readinessSyncState ? HSF.shared.readinessSyncState() : '';
      if (st === 'PENDING SYNC') {
        syncNote = '<div class="note note--warn small">NO SIGNAL — what you have ticked ' +
          'is on this phone and goes up when you get a bar. The Operator cannot see it yet.</div>';
      } else if (st === 'BLOCKED') {
        syncNote = '<div class="note note--danger small">The Operator’s system would not ' +
          'accept that. Call before you leave.</div>';
      }
    } catch (e) { /* status is a nicety, never a gate */ }

    if (phase === 'RETURN') {
      var outstanding = items.filter(function (i) {
        return !i.optional && i.state !== 'CONFIRMED';
      });
      return {
        title: 'Back at the barn',
        showBack: true,
        html:
          syncNote +
          '<div class="note note--info"><strong>Everything HSF owns comes back with a ' +
            'name on it.</strong> Tick each one as you hand it over.</div>' +
          items.map(rowFor).join('') +
          (outstanding.length
            ? '<div class="note note--warn"><strong>Still out: ' +
                esc(outstanding.map(function (i) { return i.label; }).join(', ')) +
              '</strong></div>'
            : '<div class="note note--ok"><strong>Everything is back.</strong></div>'),
        actionbar: btn('Close out the route', 'goto-endroute', 'btn--primary')
      };
    }

    return {
      title: 'Before you leave',
      showBack: true,
      html:
        syncNote +
        (data.departed
          ? '<div class="note note--ok"><strong>You left the barn at ' +
              esc(fmtClock(data.departed_at) || '—') + '.</strong>' +
              (data.departure_pending_sync
                ? '<br>Saved on this phone. The office sees it when you have a bar.' : '') +
            '</div>'
          : (canLeave
              ? '<div class="note note--ok"><strong>Ready to go.</strong> Everything ' +
                  'required is confirmed.</div>'
              : '<div class="note note--warn"><strong>Not ready yet.</strong><br>' +
                  esc(missing.length + ' thing' + (missing.length === 1 ? '' : 's') +
                    ' still to confirm: ' +
                    missing.slice(0, 4).map(function (m) { return m.label; }).join(', ') +
                    (missing.length > 4 ? ' and ' + (missing.length - 4) + ' more' : '')) +
                '</div>')) +
        (loadCount() > 1
          ? '<div class="note note--info small">This day is ' + loadCount() +
              ' truckloads. This checklist is about the truck and the day, not about ' +
              'the wood — the load manifest is separate.</div>'
          : '') +
        items.map(rowFor).join(''),
      /* NO SECOND DEPARTURE BUTTON (DP1). LEAVE THE BARN here and GO on the load screen were two
         controls for one fact, and the one drivers actually tapped (GO) recorded nothing, so TODAY
         said "Nothing needs you" with a truck on the road. GO, and START THE ROUTE on a one-load
         day, now record the departure through the same server path this button used. This
         screen is the list: answer it, then carry on. */
      actionbar: data.departed
        ? btn('Go to the route', 'goto-stops', 'btn--primary')
        : btn(canLeave ? 'DONE — BACK TO START' : (routeId ? 'Back to start' : 'No approved route yet'),
            'goto-start', canLeave ? 'btn--primary' : 'btn--ghost') +
          /* NO TRAP (FR1 Part 3, widened by OS1). Whatever is outstanding, a driver who is
             leaving can say so, and the server records the departure WITH what was
             outstanding, as its own audited kind of event. It never unlocks the checklist
             and never fires on its own: the confirm below names every missing item. */
          (!canLeave && routeId && outstandingNames.length
            ? btn('Leave anyway. HSF records what was missing', 'rdy-leave-anyway', 'btn--quiet btn--sm',
                { date: date, route: routeId, missing: outstandingNames.join(', ') })
            : '')
    };
  };

  /* ---------- THE LOAD MANIFEST (5.0H.18, Gate 4) ----------

     The screen a driver stands in front of the woodpile with. It answers three
     questions and refuses to answer a fourth it cannot:

       WHAT GOES ON — every customer in THIS load, by canonical line, with piece
       counts and any time the Operator promised. Not the whole day: loading
       load 2's wood for load 1 is the mistake the bands exist to prevent.

       DOES IT FIT — planned Junior-equivalents against the capacity this driver
       recorded. If the truck was never measured this says so plainly, because a
       reassuring fraction with an invented denominator is worse than a blank.

       WHAT HAPPENS AFTER — whether there is another load, which means a trip
       back to the barn, stated as a step rather than left as a surprise.

     CONFIRM LOAD is the driver's own statement that the truck matches the
     manifest. It is recorded locally first and mirrored when there is signal;
     the barn has no bars and a truck does not wait for a POST. */

  /* One decimal, and no trailing ".0" — 1.3, 2, 0.5. A driver reads a number,
     not a float. */
  function oneDp(v) {
    var n = Math.round(Number(v) * 10) / 10;
    return String(n);
  }

  /* ---------- THE ONE DEPARTURE (DP1, 2026-09-30) ----------

     WHAT WAS WRONG. Leaving the barn was three controls: LEAVE THE BARN at the bottom of the
     departure checklist (the only one that told the server), START THE ROUTE, and the load's GO.
     Drivers tapped the last two, because they are where the next step is, and the server never
     heard. On 2026-09-30 the Operator's TODAY read "ROUTES GO OUT TODAY … Nothing needs you" with
     the truck already out, and the departure time, which is what a driver's hours are paid from,
     was never written down.

     WHAT IT IS NOW. The first GO of the day (or START THE ROUTE on a one-load day) records the
     departure through the same server path LEAVE THE BARN used: queued on this phone first, with
     the time of the tap, so a barn with no signal loses nothing, and idempotent on its write key
     (dep_<route>_<date>), so a reconnect replay, a double tap or a second button is the same
     departure. The navigation happens at once; the network happens behind it.

     WHAT IT STILL REFUSES. The checklist can refuse to bless a departure and never refuses to
     record one (owner rule, OS1). If something required is not confirmed, GO names it and offers
     the two honest answers: stay and fix it, or LEAVE ANYWAY, which HSF records with what was
     missing. The override is never taken on the driver's behalf. */
  function departureDay() {
    return { routeId: sharedRouteId(), date: readinessDate() };
  }
  function departureKnown() {
    try {
      var d = departureDay();
      if (!d.routeId || !HSF.shared.departureFor) return false;
      return !!HSF.shared.departureFor(d.routeId, d.date).recorded;
    } catch (e) { return false; }
  }
  function departureNamesMissing(rd) {
    return ((rd && rd.missing) || []).map(function (m) { return m.label; })
      .concat(((rd && rd.items) || []).filter(function (i) { return i.state === 'PROBLEM'; })
        .map(function (i) { return i.label + ' (problem)'; }));
  }
  function askBeforeLeaving(names, d) {
    openModal({
      title: 'Not confirmed yet',
      bodyHtml: '<p><strong>' + esc(names.join(', ')) + '.</strong></p>' +
        '<p>If you are leaving now, HSF records the time you left and what was still missing. ' +
        'The office sees both.</p>' +
        btn('OPEN THE CHECKLIST', 'depart-open-checklist', 'btn--ghost btn--sm'),
      confirmLabel: 'LEAVE ANYWAY',
      cancelLabel: 'STAY AND FIX IT',
      onConfirm: function () {
        closeModal();
        HSF.shared.leaveBarn({ routeId: d.routeId, date: d.date, leavingAnyway: true })
          .then(function () { render(); });
      }
    });
  }
  /* `after` is the navigation, and it never waits for the network. */
  function departNow(after) {
    after = after || function () {};
    if (practiceState.active || previewMode() || !(window.HSF && HSF.shared && HSF.shared.leaveBarn) ||
        !departureListOn()) { after(); return; }
    var d = departureDay();
    if (!d.routeId || departureKnown()) { after(); return; }
    /* The load the driver just said is on the truck is the same fact as the departure list's
       LOAD CHECKED when the phone cannot compare the list itself (no signal). Asked once. */
    var loadSaid = loadConfirmed(1) || !!shift.startChecklist.load;
    after();
    Promise.resolve(HSF.shared.runSystemReadiness ? HSF.shared.runSystemReadiness(d.date) : null)
      .catch(function () {})
      .then(function () {
        var rd = readinessData();
        var lc = rd && (rd.items || []).filter(function (i) { return i.key === 'LOAD_CHECKED'; })[0];
        var sys = HSF.shared.systemChecks ? HSF.shared.systemChecks() : null;
        var chk = sys && sys.LOAD_CHECKED;
        if (loadSaid && lc && lc.state !== 'CONFIRMED' && (!chk || chk.human || chk.pending)) {
          return HSF.shared.confirmReadiness('LOAD_CHECKED', { date: d.date, routeId: d.routeId,
            note: 'Driver confirmed the load on the truck' });
        }
      })
      .catch(function () {})
      .then(function () {
        if (departureKnown()) return;
        var rd = readinessData();
        if (rd && !rd.ready) { askBeforeLeaving(departureNamesMissing(rd), d); return; }
        return HSF.shared.leaveBarn({ routeId: d.routeId, date: d.date }).then(function (res) {
          /* HSF's copy of the list disagreed with this phone's (a tick that never landed): the
             refusal names what it is missing, and the same two answers are offered. */
          var out = HSF.shared.departureOutstanding ? HSF.shared.departureOutstanding() : null;
          if (res && !res.ok && !res.offline && !res.checklist_pending && out &&
              out.routeId === d.routeId && !departureKnown()) {
            askBeforeLeaving(out.missing && out.missing.length ? out.missing : [out.says || 'The checklist'], d);
          }
          render();
        });
      });
  }

  Screens.load = function (idParam) {
    var total = loadCount();
    var n = Math.min(Math.max(1, parseInt(idParam, 10) || activeLoad()), total);
    var st = loadState(n);
    var stops = stopsInLoad(n);
    var cap = capacityJe();
    var je = loadPlannedJe(n);
    var pieces = loadPlannedPieces(n);
    var delivered = stops.filter(function (s) { return s.status !== 'PENDING'; }).length;
    var hasNext = n < total;

    /* DOES IT FIT. Three genuinely different answers, and the third one is the
       honest one — not a hidden default. */
    var fitHtml;
    if (cap === null) {
      fitHtml =
        '<div class="note note--warn"><strong>This truck has never been measured.</strong><br>' +
          'Nothing here can tell you whether this load fits, because nobody has ' +
          'recorded what actually goes on. Load it, then record what fit — the ' +
          'next Saturday plans itself off that number.' +
          btn('Record what fits', 'goto-truck', 'btn--ghost btn--sm') +
        '</div>';
    } else if (je > cap + 0.0001) {
      /* JUNIORS, NOT JUNIOR-EQUIVALENTS (5.0H.52, Part 33). "Junior-equivalent"
         is the optimizer's word for a unit of wood. A driver standing at the
         barn has never used it. The number is the same; the word is theirs. */
      fitHtml =
        '<div class="note note--danger"><strong>This load is bigger than your truck.</strong><br>' +
          'Planned ' + esc(oneDp(je)) + ' Juniors against ' + esc(oneDp(cap)) +
          ' recorded. Call the Operator before you load — do not guess at the driveway.' +
        '</div>';
    } else {
      /* AND THE HEADROOM, WHICH IS THE THING A DRIVER ACTUALLY WANTS. "1.3 of
         1.6" makes a person do the subtraction while holding a wheelbarrow. */
      var spare = Math.max(0, Math.round((cap - je) * 10) / 10);
      fitHtml =
        '<div class="note note--ok"><strong>Fits your truck.</strong> ' +
          esc(oneDp(je)) + ' of ' + esc(oneDp(cap)) + ' Juniors · ' +
          (spare > 0 ? esc(oneDp(spare)) + ' left' : 'full') + '.</div>';
    }

    /* REPORTED, NOT YET RE-PLANNED (P2R): see the fit note below. */
    var fullReported = !!st.truckFullSentAt && !loadConfirmed(n) &&
      String(routeShape().version == null ? null : routeShape().version) === String(st.truckFullVersion == null ? null : st.truckFullVersion);
    var leftSet = {};
    if (fullReported) (st.truckFullLeft || []).forEach(function (k) { leftSet[k] = true; });

    var manifest = stops.length
      ? '<ul class="list">' + stops.map(function (s, i) {
          var lines = stopLines(s);
          var lineHtml = lines.length
            ? '<ul class="small" style="margin:6px 0 0 0;padding-left:18px">' +
                lines.map(function (l) {
                  /* A fill-my-space line has no pieces to load: its count is an estimate. */
                  var per = l.fillMySpace ? 0 : (l.package === 'CUSTOM'
                    ? (Number(l.customPieces) || 0)
                    : pkgTargetCount(l.package, stdPk(s)));
                  var qty = Number(l.quantity) || 1;
                  return '<li>' + esc(lineLabel(l)) + (qty > 1 ? ' &times; ' + qty : '') +
                    (per ? ' <span class="muted">(' + esc(String(per * qty)) + ' pieces)</span>' : '') +
                    '</li>';
                }).join('') +
              '</ul>'
            : '<div class="small muted">No item lines on this stop.</div>';
          /* A time the Operator committed to is a LOADING fact before it is a
             driving one — it decides what goes on the truck first. */
          var commit = (s.timeCommit || '').trim();
          var when = (s.windowPart ? s.windowPart.toLowerCase() : '');
          var promise = commit
            ? '<div class="small"><strong>Promised: ' + esc(commit) + '</strong></div>'
            : (when ? '<div class="small muted">' + esc(when) + '</div>' : '');
          var doneBadge = s.status !== 'PENDING'
            ? '<span class="pill pill--ok">' + esc(s.status === 'COMPLETE' ? 'Done' : 'Closed') + '</span>' : '';
          /* ROUTE PRIVACY APPLIES HERE TOO (5.0C, kept in 5.0H.18).

             The route list shows a future Operator-supplied stop by ADDRESS
             only. A manifest that named every customer in the load would be a
             way around that rule, and loading wood needs the quantities and the
             address, not the person's name. The stop being worked, and anything
             already delivered, show normally — the driver needs those. */
          var isCurrent = (nextPendingStop() && nextPendingStop().id === s.id) ||
                          s.status !== 'PENDING';
          var privateFuture = !!s.sharedOrderId && !isCurrent;
          var heading = privateFuture
            ? (s.address || 'Address on file')
            : (s.name || s.address || 'Customer');
          return '<li class="card" style="margin-bottom:10px">' +
            '<div class="card-head"><h3>' + (i + 1) + '. ' + esc(heading) +
              '</h3>' + doneBadge +
              (leftSet[s.sharedStopId] ? '<span class="pill pill--warn">STAYS AT THE BARN</span>' : '') +
            '</div>' +
            (!privateFuture && s.address ? '<div class="small muted">' + esc(s.address) + '</div>' : '') +
            lineHtml + promise +
            (s.service ? '<div class="small muted">' + esc(String(s.service).toLowerCase()) + '</div>' : '') +
          '</li>';
        }).join('') + '</ul>'
      : '<div class="note">No customers on this load.</div>';

    var timings =
      '<dl class="kvlist">' +
        '<div class="kv"><dt>Customers</dt><dd>' + stops.length +
          (delivered ? ' (' + delivered + ' delivered)' : '') + '</dd></div>' +
        (fullReported ? '' :
        (loadHasFill(n)
          /* FILL MY SPACE (0082): what to bring and what to deliver are different questions, and
             neither is the planning estimate. */
          ? '<div class="kv" data-fill-need="' + n + '"><dt>EXPECTED NEED</dt><dd>' + esc(loadFillNeedWords(n)) + '</dd></div>' +
            '<div class="kv" data-fill-reserve="' + n + '"><dt>LOAD RESERVE</dt><dd>Bring enough to fill the space; the truck limit is the ceiling' +
              (cap !== null ? ' (' + esc(oneDp(cap)) + ' Juniors recorded for your truck)' : '') + '</dd></div>'
          : '<div class="kv"><dt>Pieces to load</dt><dd>' +
          (pieces === null ? 'Cannot be worked out from this route' : esc(String(pieces))) +
          '</dd></div>')) +
        (st.startedAt ? '<div class="kv"><dt>Loading started</dt><dd>' + esc(fmtClock(st.startedAt)) + '</dd></div>' : '') +
        (st.confirmedAt ? '<div class="kv"><dt>Load confirmed</dt><dd>' + esc(fmtClock(st.confirmedAt)) + '</dd></div>' : '') +
        (st.leftBarnAt ? '<div class="kv"><dt>Left the barn</dt><dd>' + esc(fmtClock(st.leftBarnAt)) + '</dd></div>' : '') +
        (st.returnedAt ? '<div class="kv"><dt>Back at the barn</dt><dd>' + esc(fmtClock(st.returnedAt)) + '</dd></div>' : '') +
      '</dl>';

    var nextNote = hasNext
      ? (function () {
          var p = loadPlace(n + 1);
          return '<div class="note note--info"><strong>' +
            (p ? 'After this load you go to ' + esc(p.name) + ' for the next one.'
               : 'After this load you come back to the barn.') + '</strong><br>' +
            (p && p.address ? esc(p.address) + '<br>' : '') +
            'Load ' + (n + 1) + ' of ' + total + ' is ' + stopsInLoad(n + 1).length +
            ' more customer(s). It is part of the day, not an extra trip.</div>';
        })()
      : (total > 1
          ? '<div class="note note--ok"><strong>This is the last load of the day.</strong> ' +
            'After it, the return checklist.</div>'
          : '');

    /* COUNT OR NO COUNT, FROM THE APPROVED ROUTE (5.0H.81F, Stage C2).
       NO COUNT: fill the truck, no counter. COUNT: the final load, one total
       target, counted here with the existing counter. A route with no barn
       events shows neither. */
    var bev = barnEventFor(n);
    var fillLoad = loadHasFill(n);
    var countTarget = bev && bev.count === 'COUNT' && Number(bev.count_target_pieces) > 0 && !fillLoad
      ? Number(bev.count_target_pieces) : null;
    var counted = barnCountTotal(n);
    var bc = loadState(n).barnCount || { loads: [], adj: 0 };
    var countHtml = '';
    if (bev && bev.count === 'NO_COUNT') {
      countHtml = '<div class="note note--info"><strong>NO COUNT. FILL THE TRUCK.</strong><br>' +
        'You come back to the barn for more wood later, so nothing is counted on this load. ' +
        'Every customer is still counted at their house.</div>';
    } else if (bev && bev.count === 'COUNT' && fillLoad) {
      /* FILL MY SPACE (0082): the final load carries a fill-my-space stop. There is no piece
         target to count out; the counter stays for a driver who wants the number. */
      countHtml = '<div class="card" id="barnCount" data-fill-load="' + n + '">' +
        '<div class="card-head"><h2 class="h" style="margin:0">FINAL LOAD</h2>' +
          '<span class="pill pill--brand">FILL MY SPACE</span></div>' +
        (loadConfirmed(n)
          ? '<p class="small mb0">Loaded' + (counted ? ' (' + counted + ' pieces counted)' : '') + '.</p>'
          : '<p class="small"><strong>' + esc(FILL_LOAD_WORDS) + '</strong> ' +
              'This load has no piece target. Count what goes on as one total if you can.</p>' +
            loadCounterHtml({ scope: 'barn', id: String(n), sec: 0,
              loads: bc.loads || [], adj: bc.adj || 0, target: 0 })) +
        '</div>';
    } else if (bev && bev.count === 'COUNT') {
      var reached = countTarget !== null && counted >= countTarget;
      countHtml = '<div class="card" id="barnCount">' +
        '<div class="card-head"><h2 class="h" style="margin:0">COUNT FINAL LOAD</h2>' +
          '<span class="pill ' + (reached ? 'pill--ok' : 'pill--brand') + '">' +
            (countTarget ? 'TARGET ' + countTarget : 'COUNT') + '</span></div>' +
        (loadConfirmed(n)
          ? '<p class="small mb0">Counted ' + counted + (countTarget ? ' of ' + countTarget : '') + ' pieces onto the truck.</p>'
          : '<p class="small">This is your last load of the day. Count every piece that goes on, as one total. ' +
              (countTarget ? 'The target is the pieces for your remaining customers plus 5%, and it fits your truck.'
                           : 'HSF has no piece target for this load, so count what goes on.') + '</p>' +
            loadCounterHtml({ scope: 'barn', id: String(n), sec: 0,
              loads: bc.loads || [], adj: bc.adj || 0, target: countTarget || 0 }) +
            (countTarget
              ? '<div class="note ' + (reached ? 'note--ok' : 'note--warn') + '"><strong>' +
                  (reached ? 'COUNT REACHED. LOAD READY.' : 'Counted ' + counted + ' of ' + countTarget + '.') +
                  '</strong>' + (reached ? '' : ' Short by ' + (countTarget - counted) + '.') + '</div>'
              : '')) +
        '</div>';
    }
    /* TRUCK IS FULL (P2R, 2026-09-21).
       One question the driver can actually answer — whose wood is still at the
       barn — and one about why. Nothing to work out in Junior-equivalents: the
       server knows every stop's size and does the sum. Future customers are
       named by ADDRESS, exactly as the manifest above names them. */
    var truckFullHtml = '';
    if (st.truckFullOpen && !loadConfirmed(n)) {
      var picks = st.truckFullPicks || {};
      truckFullHtml = '<div class="card" id="truckFull">' +
        '<h2 class="h">The truck is full</h2>' +
        '<p class="small">Tap whose wood is still at the barn. HSF works out a new route from what actually fit.</p>' +
        stops.filter(function (x) { return x.status === 'PENDING' && x.sharedStopId; }).map(function (x) {
          var cur = (nextPendingStop() && nextPendingStop().id === x.id);
          var label = (!!x.sharedOrderId && !cur) ? (x.address || 'Address on file') : (x.name || x.address || 'Customer');
          /* The app's own tick-box row: a choice looks like a choice, and the
             red button at the bottom stays the one action on the screen. */
          return checkRow(x.sharedStopId, label + ' \u00b7 ' + pkgLabel(x), !!picks[x.sharedStopId],
            'truck-full-pick', { data: { id: x.sharedStopId, load: n } });
        }).join('') +
        '<h3 class="h" style="margin-top:12px">Why?</h3>' +
        optRow('It physically would not fit', 'truck-full-cause', st.truckFullCause !== 'OTHER', '',
                 { id: 'SPACE_LIMITED', load: n }) +
        optRow('Something else', 'truck-full-cause', st.truckFullCause === 'OTHER', '',
               { id: 'OTHER', load: n }) +
        (st.truckFullCause === 'OTHER'
          ? '<p class="small muted">HSF still re-plans today, but will not treat this as evidence about the size of your truck.</p>'
          : '') +
      '</div>';
    }

    /* REPORTED, NOT YET RE-PLANNED (P2R). The phone cannot re-plan; until the
       new route arrives it stops claiming the load fits or asking for a count
       target built on wood the driver just said is still at the barn. */
    if (fullReported) {
      var leftNames = stops.filter(function (x) { return leftSet[x.sharedStopId]; }).map(function (x) {
        var cur = (nextPendingStop() && nextPendingStop().id === x.id);
        return esc((!!x.sharedOrderId && !cur) ? (x.address || 'Address on file') : (x.name || x.address || 'Customer'));
      });
      fitHtml = '<div class="note note--warn" id="truckFullReported"><strong>TRUCK IS FULL — REPORTED.</strong><br>' +
        (leftNames.length ? 'Stays at the barn: ' + leftNames.join(', ') + '.<br>' : '') +
        'Load everything else. HSF sends your updated route as soon as there is signal.</div>';
      countHtml = '';
    }

    var readyLabel = !bev ? 'CONFIRM THIS LOAD IS ON THE TRUCK'
      : (!fullReported && countTarget !== null && counted < countTarget
          ? 'LOAD READY (' + counted + ' of ' + countTarget + ')' : 'LOAD READY');

    var reloadFirst = n > 1
      ? '<div class="note note--brand"><strong>Reload first.</strong> ' +
          'This load starts at the barn, not at a customer. Load ' + (n - 1) +
          ' is finished and the truck is empty.</div>'
      : '';

    /* ONE QUESTION AT A TIME (P2R). While the driver is saying the truck is full,
       that question IS the screen — the counter and the manifest are for a load
       that fits, and leaving them above the question put the choices below the
       fold with only a SEND button in sight. */
    if (st.truckFullOpen && !loadConfirmed(n)) {
      return {
        title: loadLabel(n),
        showBack: true,
        html: truckFullHtml +
          btn('Never mind — it fits', 'truck-full-cancel', 'btn--ghost', { id: n }),
        actionbar: btn(truckFullReady(st) ? 'SEND — THE REST STAYS AT THE BARN' : 'Tap whose wood is still at the barn',
          'truck-full-send', 'btn--primary', { id: n }, !truckFullReady(st))
      };
    }

    return {
      title: loadLabel(n),
      showBack: true,
      html:
        (total > 1
          ? '<div class="pill-row" style="margin-bottom:10px">' +
              (function () {
                var pills = '';
                for (var i = 1; i <= total; i++) {
                  var cls = i === n ? 'pill pill--brand' : (loadConfirmed(i) ? 'pill pill--ok' : 'pill');
                  pills += '<button type="button" class="' + cls + '" data-act="goto-load" data-id="' + i + '"' +
                    ' style="border:0;cursor:pointer">LOAD ' + i + '</button>';
                }
                return pills;
              })() +
            '</div>'
          : '') +
        reloadFirst +
        fitHtml +
        countHtml +
        '<div class="card"><h2 class="h">This load</h2>' + timings + '</div>' +
        '<h2 class="h">What goes on the truck</h2>' +
        '<p class="small muted">' + esc(routeShape().stopOrderBasis ||
          'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER') + '</p>' +
        manifest +
        truckFullHtml +
        /* The way in is quiet on purpose: most loads fit, and LOAD READY stays
           the one obvious next action. */
        (!loadConfirmed(n) && !st.truckFullOpen && !fullReported && hasSharedRoute()
          ? btn('Truck is full', 'truck-full-open', 'btn--ghost', { id: n }) : '') +
        nextNote +
        (loadConfirmed(n) ? extraWoodHtml(n) : '') +
        (loadConfirmed(n)
          ? btn('Back to the route', 'goto-stops', 'btn--ghost')
          : ''),
      /* LOAD READY, THEN GO (5.0H.81F). Never blocked by the count: a short
         count is recorded as short, and the route goes on. */
      actionbar: loadConfirmed(n)
        ? (st.leftBarnAt ? btn('Go to the route', 'goto-stops', 'btn--primary')
                         : btn(bev ? 'GO' : 'LEFT THE BARN', 'load-left-barn', 'btn--primary', { id: n }))
        : (st.truckFullOpen
            ? btn(truckFullReady(st) ? 'SEND — THE REST STAYS AT THE BARN' : 'Tap whose wood is still at the barn',
                  'truck-full-send', 'btn--primary', { id: n }, !truckFullReady(st))
            : btn(readyLabel, 'load-confirm', 'btn--primary', { id: n }))
    };
  };

  function truckFullReady(st) {
    var p = st.truckFullPicks || {};
    return Object.keys(p).some(function (k) { return p[k]; });
  }
  function hasSharedRoute() {
    return !!(shift.sharedRoute && (shift.sharedRoute.route_id || shift.sharedRoute.routeId));
  }

  /* ANYTHING SPARE ON THERE? ASKED ONCE, ANSWERABLE, NEVER REQUIRED
     (5.0H.57, Part 18).

     Every other kind of spare wood the software works out by itself: a customer
     cancels, an order shrinks, a stop moves to another driver — the wood is
     still in the bed and the app already knows. This is the only case no event
     implies, and it is the one the owner described: somebody throws an extra
     third on because there was room.

     It appears AFTER the load is confirmed, so it is never in the way of
     getting out of the barn, and nothing depends on it. Untouched means
     UNKNOWN, which is the truth — "no extra" and "nobody said" are different
     facts and the app must not answer the second on a driver's behalf.

     Four amounts, no number box. A driver glancing at a truck bed is not
     measuring it, and a field inviting 0.37 would be asking for a precision
     nobody has. */
  var EXTRA_WOOD_CHOICES = [
    { je: 0,    label: 'Nothing spare' },
    { je: 0.33, label: 'About a third' },
    { je: 0.5,  label: 'About a half' },
    { je: 1,    label: 'About a whole Junior' }
  ];

  function extraWoodHtml(n) {
    var st = loadState(n);
    var chosen = st.extraWoodJe;
    var said = chosen !== undefined && chosen !== null;
    return '<div class="card"><h2 class="h">Anything spare on the truck?</h2>' +
      '<p class="small muted">' +
        (said
          ? 'Recorded. Tap a different one if you were wrong.'
          : 'Only if you loaded extra on purpose. Skip this — it is not required, ' +
            'and the app already knows about cancellations.') +
      '</p><div class="btn-row btn-row--wrap">' +
      EXTRA_WOOD_CHOICES.map(function (c) {
        var on = said && Number(chosen) === c.je;
        return btn(c.label, 'extra-wood',
          'btn--sm ' + (on ? 'btn--primary' : 'btn--ghost'),
          { load: n, je: c.je });
      }).join('') +
      '</div></div>';
  }

  /* ---------- Optional load check ----------

     Tier 2 by design: it exists to stop preventable shortages and to collect
     honest capacity data, and it is wired so that every part of it can fail
     without touching a delivery. No gate depends on it, START THE ROUTE never
     waits for it, and if the planned demand cannot be worked out from the route
     already on the phone the screen says so rather than inventing a number. */

  /* THE BARN COUNT IS THE ENGINE'S, FOR THE LOAD THE DRIVER IS ON (5.0H.81E).

     This summed every stop left in the day and called it the amount "before a
     reload", which was wrong on any day with a reload. COUNT or NO COUNT and
     the one total target now arrive with the approved route (barn events),
     derived once on the server; the phone does no arithmetic of its own. */
  function barnEventFor(n) {
    var list = routeShape().barnEvents;
    if (!list || !list.length) return null;
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].load_index) === Number(n)) return list[i];
    }
    return null;
  }

  function plannedPiecesNeeded() {
    /* Only from the route that is actually on this phone. A guess here would be
       worse than nothing: it would tell a driver they have enough wood. */
    var e = barnEventFor(activeLoad());
    if (!e || e.count !== 'COUNT') return null;
    /* FILL MY SPACE (0082): the load's target was built from a planning estimate. Counting
       out exactly that is the one thing a fill-my-space load must never be told to do. */
    if (loadHasFill(activeLoad())) return null;
    var target = Number(e.count_target_pieces);
    return target > 0 ? target : null;
  }

  /* What the driver has counted onto load n at the barn. */
  function barnCountTotal(n) {
    var bc = loadState(n).barnCount;
    return bc ? sumLoads(bc.loads || [], bc.adj || 0) : 0;
  }

  Screens.loadcheck = function () {
    /* ONE COUNTER (5.0H.81F). A COUNT load is counted on its own load screen,
       so this older screen never offers a second counter for the same wood. */
    var evNow = barnEventFor(activeLoad());
    if (evNow && evNow.count === 'COUNT') return Screens.load(String(activeLoad()));
    var need = plannedPiecesNeeded();
    var counted = loadCheckTotal();
    var enough = (need !== null) && counted >= need;
    var ev = barnEventFor(activeLoad());

    /* NO COUNT: another trip to the barn comes later, so counting this load is
       paid time that buys nothing. No counter, no target. */
    if (ev && ev.count === 'NO_COUNT') {
      return {
        title: loadLabel(activeLoad()) + ' · NO COUNT',
        showBack: true,
        html:
          '<div class="note note--info"><strong>NO COUNT — FILL THE TRUCK.</strong><br>' +
            'You come back to the barn for more wood later, so nothing is counted on this load. ' +
            'Every customer is still counted at their house.</div>' +
          btn('BACK', 'loadcheck-skip', 'btn--ghost'),
        actionbar: ''
      };
    }

    return {
      title: 'Optional load check',
      showBack: true,
      html:
        '<div class="note note--info"><strong>Optional — the route can continue without this.</strong> ' +
          'Count the pieces as they go on the truck. Nothing here blocks starting, and skipping it ' +
          'costs you nothing.</div>' +
        loadCounterHtml({
          scope: 'loadcheck', id: '', sec: 0,
          loads: (shift.loadCheck && shift.loadCheck.loads) || [],
          adj: (shift.loadCheck && shift.loadCheck.adj) || 0,
          target: need === null ? 0 : need
        }) +
        (need === null
          ? '<div class="note note--warn"><strong>No planned piece count available.</strong> ' +
              'Your route is not on this phone yet, or HSF has no count for this load. ' +
              'Count if you want the number for later — the app will not guess what you need.</div>'
          : '<div class="note ' + (enough ? 'note--ok' : 'note--warn') + '">' +
              '<strong>' + (enough ? 'COUNT REACHED — LOAD READY' : 'FINAL DELIVERY LOAD · COUNT') + '</strong><br>' +
              'Counted ' + counted + ' · target ' + need + ' pieces for this last load (5% extra included).' +
              (enough ? '' : ' Short by ' + (need - counted) + '.') +
            '</div>') +
        '<p class="small muted">This is a <strong>driver count of what was loaded</strong> — not what gets ' +
          'delivered, and not a measurement of the truck. Leftovers and reloads are normal.</p>' +
        btn('SAVE AND CARRY ON', 'loadcheck-save', 'btn--primary btn--big') +
        btn('SKIP — no count today', 'loadcheck-skip', 'btn--ghost'),
      actionbar: ''
    };
  };

  function loadCheckTotal() {
    var arr = (shift.loadCheck && shift.loadCheck.loads) || [];
    var adj = (shift.loadCheck && shift.loadCheck.adj) || 0;
    var sum = 0;
    for (var i = 0; i < arr.length; i++) sum += Number(arr[i]) || 0;
    return sum + adj;
  }

  /* ---------- Starting route ---------- */

  Screens.startroute = function () {
    var firstStop = getStop(shift.startRouteCustomerId) || shift.stops[0] || null;
    /* Falls back to the free-text name shown when no stops have been added yet. */
    var customerName = firstStop ? firstStop.name : (shift.startRouteCustomerName || '');
    var msg = SOP.MESSAGES.startingRoute({
      driver: shift.driverName || '[NAME]',
      customer: customerName || '[CUSTOMER]',
      eta: fmtTime12(shift.startRouteEta) || ''
    });

    var stopOptions = [['', shift.stops.length ? 'Choose a stop' : 'No stops added yet']].concat(
      shift.stops.map(function (s) { return [s.id, s.name || 'Unnamed stop']; })
    );

    return {
      title: 'Start notice (remote start)',
      showBack: true,
      html:
        '<div class="note note--info">Only needed when you start <strong>away from the barn</strong> or the Operator is not there to see you off. A normal barn start needs no start text — live location sharing and the first customer ETA text cover it.</div>' +
        '<div class="card">' +
          /* The driver is the paired identity (5.0H.81); a typed name here was a
             third answer to WHO ARE YOU?. Shown, not edited, once paired. */
          (pairedName()
            ? '<p class="small"><strong>Driver:</strong> ' + esc(pairedName()) + '</p>'
            : field('Driver name', textInput('shift.driverName', shift.driverName, { placeholder: 'Your name', autocomplete: 'name' }))) +
          field('First customer', selectInput('shift.startRouteCustomerId', shift.startRouteCustomerId, stopOptions),
            shift.stops.length ? '' : 'Add stops first, or type the name below.') +
          (shift.stops.length ? '' : field('First customer name', textInput('shift.startRouteCustomerName', shift.startRouteCustomerName || '', { placeholder: 'Customer name' }))) +
          field('ETA to first customer (optional)', textInput('shift.startRouteEta', shift.startRouteEta, { type: 'time' }),
            'Leave blank — the real ETA is read from navigation in the first customer text.') +
        '</div>' +
        '<h2 class="h">Message to operator</h2>' +
        msgBlock(msg) +
        rereadHtml('Check the driver and first-customer names.') +
        copyShareRow('startroute') +
        '<div class="note note--info">Nothing is sent automatically. Share it, confirm it sent — or continue and it waits in the <strong>Outbox</strong>.</div>' +
        (shift.stops.length === 0 ? btn('Add stops', 'goto-stops', 'btn--ghost') : ''),
      actionbar: btn('CONTINUE TO ROUTE', 'mark-startroute-sent', 'btn--primary')
    };
  };

  /* ---------- Stops list ---------- */

  Screens.stops = function () {
    var rows;
    if (!shift.stops.length) {
      /* NO ROUTE ON THIS PHONE, SAID AS THE FACT IT IS (5.0H.81). "Add each
         stop by hand" is the manual mode, offered only once it is chosen. */
      var t0 = routeTruthNow();
      rows = shift.manualMode
        ? '<div class="note">No stops yet. Add each stop from the printed route.</div>'
        : '<div class="note"><strong>Today\u2019s route is not on this phone.</strong> ' +
            esc(routeMissingWords(t0)) + '</div>' +
          btn(t0.syncing ? 'GETTING TODAY\u2019S ROUTE\u2026' : 'GET TODAY\u2019S ROUTE', 'route-get',
              'btn--primary', null, !!t0.syncing);
    } else {
      /* THE BARN RELOAD IS A STEP, NOT A GAP (5.0H.18, Gate 4).

         The route used to be one flat list. A day that needs two truckloads
         then read as "seven customers", with the trip back to the barn between
         customer four and customer five existing nowhere on the phone. A driver
         following that list arrives at customer five with an empty truck.

         The band comes from the server, so this only renders what is already
         true of the approved day. A one-load day is unchanged — no headers, no
         extra taps, nothing added to a day that does not need it. */
      var banded = loadCount() > 1;
      var lastBand = 0;
      rows = '<ul class="list">' + shift.stops.map(function (s, i) {
        var cls = s.status === 'COMPLETE' ? ' rowlink--done' : (s.status === 'SKIPPED' || s.status === 'CANCELED' ? ' rowlink--skipped' : '');
        var isNext = s.status === 'PENDING' && nextPendingStop() && nextPendingStop().id === s.id;
        if (isNext) cls += ' rowlink--active';
        var dueC = stopDueCents(s);
        /* ROUTE PRIVACY (5.0C): a stop that came from the Operator and is not
           the one being worked shows its ADDRESS ONLY. No customer name, phone,
           package, amount, placement, review context or notes. The current/next
           stop and anything already completed show normally, because the driver
           needs them. */
        var isCurrentStop = isNext || s.status !== 'PENDING';
        var privateFuture = !!s.sharedOrderId && !isCurrentStop;
        var sub = privateFuture
          ? 'Details unlock when this becomes your current stop'
          : [tripWords(s), pkgLabel(s), s.service, dueWords(s)]
              .filter(Boolean).join(' · ');
        if (privateFuture && tripWords(s)) sub = tripWords(s) + ' · ' + sub;
        var badge = s.status === 'COMPLETE' ? '<span class="pill pill--ok">Done</span>'
          : (s.status === 'SKIPPED' ? '<span class="pill pill--warn">Moved on</span>'
          : (s.status === 'CANCELED' ? '<span class="pill pill--danger">Canceled</span>'
          : (isNext ? '<span class="pill pill--brand">Next</span>' : '')));
        /* A header for each load, and — between two loads — the reload itself,
           with the tap that opens the next manifest. */
        var divider = '';
        if (banded) {
          var band = stopLoad(s);
          if (band !== lastBand) {
            var mine = stopsInLoad(band);
            var allDoneBefore = lastBand > 0 && stopsInLoad(lastBand).every(function (x) {
              return x.status !== 'PENDING';
            });
            if (lastBand > 0) {
              divider +=
                '<li class="card card--brand" style="margin:12px 0">' +
                  '<div class="card-head"><h3>BACK TO THE BARN</h3>' +
                    '<span class="pill' + (loadConfirmed(band) ? ' pill--ok' : ' pill--brand') + '">' +
                    (loadConfirmed(band) ? 'Reloaded' : 'Reload') + '</span></div>' +
                  '<p class="small mb0">Load ' + lastBand + ' is finished and the truck is empty. ' +
                    'Drive back and load ' + band + ' of ' + loadCount() + '.' +
                    (function () {
                      /* The reload says how to load before the driver arrives (5.0H.81F). */
                      var be = barnEventFor(band);
                      if (!be) return '';
                      if (be.count === 'COUNT' && loadHasFill(band)) {
                        return ' <strong>' + esc(FILL_LOAD_WORDS) + '</strong>';
                      }
                      return be.count === 'COUNT'
                        ? ' <strong>COUNT FINAL LOAD' + (Number(be.count_target_pieces) > 0 ? ': ' + be.count_target_pieces + ' pieces' : '') + '.</strong>'
                        : ' <strong>NO COUNT: fill the truck.</strong>';
                    })() + '</p>' +
                  btn(loadConfirmed(band) ? 'Open load ' + band : 'RELOAD — LOAD ' + band,
                    allDoneBefore ? 'load-returned' : 'goto-load',
                    'btn--primary btn--sm', { id: allDoneBefore ? lastBand : band }) +
                '</li>';
            }
            divider +=
              '<li style="list-style:none;margin:14px 0 6px"><h2 class="h" style="margin:0">' +
                'LOAD ' + band + ' OF ' + loadCount() +
                ' <span class="small muted">· ' + mine.length +
                (mine.length === 1 ? ' customer' : ' customers') + '</span>' +
              '</h2>' +
              '<button type="button" class="btn btn--quiet btn--sm" data-act="goto-load" data-id="' +
                band + '">See what goes on this load</button></li>';
            lastBand = band;
          }
        }
        return divider +
          '<li><button type="button" class="rowlink' + cls + '" data-act="goto-stop" data-id="' + esc(s.id) + '">' +
          '<span class="num">' + (i + 1) + '</span>' +
          '<span class="rowlink-main"><span class="rowlink-title">' +
            esc(privateFuture ? (s.address || 'Address on file') : (s.name || 'Unnamed stop')) + '</span>' +
          '<span class="rowlink-sub">' + esc(sub) + '</span></span>' +
          badge +
          '<span class="rowlink-arrow" aria-hidden="true">&#8250;</span></button></li>';
      }).join('') + '</ul>';
    }

    return {
      title: 'Route',
      showBack: true,
      html:
        /* COMING BACK FROM ANOTHER APP LANDS ON THE OPEN CUSTOMER (5.0H.61).
         *
         * A delivery is full of leaving: Maps to drive, Camera for the photo,
         * Messages for the ETA and the thank-you, the phone locking in a
         * pocket. Every one of those returns is a chance to come back to the
         * route list, see a tidy list of customers, and tap the next one --
         * which is exactly what happened on 5 September.
         *
         * The resume card was on the home screen only, and the home screen is
         * not where a working driver comes back to. It is here too now, above
         * the list, so the customer he is part way through is the first thing
         * he sees wherever he lands. */
        resumeCardHtml() +
        (loadCount() > 1
          ? '<div class="note note--info"><strong>This day is ' + loadCount() +
              ' truckloads.</strong> The barn reload between them is a step on this ' +
              'list, in the order it happens.</div>'
          : '') +
        rows +
        btn('Add a stop', 'add-stop', 'btn--ghost btn--sm'),
      /* THE BIGGEST CONTROL IS THE NEXT THING TO DO (5.0H.52, Part 40).
       *
       * This screen's sticky action bar was ADD A STOP — drawn in HSF red,
       * bigger than anything else, on a screen whose whole purpose is the
       * route the driver was sent. Adding a stop is an exception a driver
       * takes maybe twice a season; the next customer is what they are here
       * for. So the bar carries the next stop, and adding one is a quiet
       * control at the end of the list where an exception belongs.
       *
       * The paragraph that used to sit above the list went with it: "the
       * operator's route total is the source of truth for the amount due" is
       * an internal rule, not something a driver in a driveway needs read to
       * them. The price is on the stop. */
      actionbar: (function () {
        var next = nextPendingStop();
        /* Tomorrow's route is looked at, not started (4.20.14). */
        if (routeDayAhead() && !shift.startedAt) return prepareButtonHtml('btn--primary');
        return next
          ? btn('Go to ' + esc(next.name || next.address || 'the next stop'),
                'goto-stop', 'btn--primary', { id: next.id })
          : btn('Add a stop', 'add-stop', 'btn--ghost');
      })()
    };
  };

  /* ---------- Stop edit (customer card) ---------- */

  Screens.stopedit = function (id) {
    var s = getStop(id);
    if (!s) return notFound();
    var b = 'stop.' + s.id + '.';

    return {
      title: s.name ? 'Edit ' + s.name : 'New stop',
      showBack: true,
      html:
        '<div class="card">' +
          '<h2 class="h">Customer</h2>' +
          field('Customer name', textInput(b + 'name', s.name, { placeholder: 'Full name' })) +
          field('Title used in texts', selectInput(b + 'title', s.title, [
            ['', 'Not chosen yet'], ['Mr.', 'Mr.'], ['Mrs.', 'Mrs.'], ['Ms.', 'Ms.'], ['Dr.', 'Dr.']
          ]), 'Texts use the title and last name you choose here. With no title chosen, an obvious man\'s or woman\'s first name gets Mr. or Ms. with the last name (Silas Mercer is Mr. Mercer); any other name gets the first name. Choose a title if you know it.') +
          field('Phone', textInput(b + 'phone', s.phone, { type: 'tel', inputmode: 'tel', placeholder: '(555) 555-5555' })) +
          field('Address', textArea(b + 'address', s.address, { rows: 2, placeholder: 'Street, city' })) +
        '</div>' +

        '<div class="card">' +
          '<h2 class="h">Order</h2>' +
          field('Package', selectInput(b + 'pkg', s.pkg, [
            ['', 'CHOOSE THE PACKAGE…'],
            ['FRESHMAN', 'Freshman'], ['SOPHOMORE', 'Sophomore'], ['JUNIOR', 'Junior'],
            ['SENIOR', 'Senior'], ['CUSTOM', 'Custom order']
          ])) +
          (s.pkg === 'CUSTOM' ? field('Custom order description', textInput(b + 'customDesc', s.customDesc, { placeholder: 'e.g. Custom order 120 pieces' })) : '') +
          field('Service', selectInput(b + 'service', s.service, [
            ['', 'CHOOSE: STACKED OR DUMPED…'],
            ['STACKED', 'STACKED'], ['DUMPED', 'DUMPED (no stacking)']
          ]), s.service === 'DUMPED' ? 'Pre-selected dumping: the 2.5% discount is applied automatically.' : '') +
          (function () {
            var std = stopStdPriceCents(s);
            var typed = String(s.amountDue || '').trim();
            var auto = '';
            if (s.pkg === 'CUSTOM') {
              auto = '<div class="note note--info small">Custom orders price themselves from the recorded count on site — no amount needed here.</div>';
            } else if (std) {
              auto = '<div class="note note--ok small"><strong>Amount due (auto from current standards): $' + esc(money(fromCents(std))) + '</strong><br>' +
                'Changes automatically if the package or service changes.</div>';
            } else if (s.pkg || s.service) {
              auto = '<div class="note small muted">Pick the package and service to see the amount due.</div>';
            }
            var overrideWarn = '';
            if (typed && std !== null && std !== undefined && toCents(parseMoney(typed)) !== std) {
              overrideWarn = '<div class="note note--warn small"><strong>ORDER TOTAL OVERRIDE: $' + esc(money(parseMoney(typed))) +
                '</strong> (standard would be $' + esc(money(fromCents(std))) + '). The override wins.</div>';
            }
            return auto + overrideWarn +
              field('ORDER TOTAL OVERRIDE (optional)', textInput(b + 'amountDue', s.amountDue, { type: 'text', inputmode: 'decimal', placeholder: 'Leave blank to use the standard' }),
                'Only for a real submitted order total that differs from the standard (e.g. an older website order). Leave blank and the current standard prices the stop.');
          })() +
          field('Payment method if known', selectInput(b + 'payMethodKnown', s.payMethodKnown, [
            ['', 'Not known'], ['CASH', 'Cash'], ['CHECK', 'Check'], ['VENMO', 'Venmo'], ['ZELLE', 'Zelle']
          ])) +
        '</div>' +

        '<div class="card">' +
          '<h2 class="h">Route instructions</h2>' +
          field('Review status', selectInput(b + 'reviewStatus', s.reviewStatus, [
            ['', 'CHOOSE…'],
            ['ASK', 'ASK FOR REVIEW'], ['ALREADY', 'ALREADY REVIEWED']
          ]), 'If uncertain, ASK.') +
          field('Review on file (optional)', textInput(b + 'reviewOnFile', s.reviewOnFile, { placeholder: 'e.g. Susan Smith' }),
            'Who actually left the review, if the Operator knows. Context only — never blocks asking someone else.') +
          field('Expected home', selectInput(b + 'expectedHome', s.expectedHome, [
            ['', 'CHOOSE…'], ['YES', 'YES'], ['NO', 'NO']
          ])) +
          field('Placement / access instructions', textArea(b + 'placement', s.placement, { rows: 3, placeholder: 'Where the wood goes, gate codes, driveway notes' })) +
          field('Window', selectInput(b + 'windowPart', s.windowPart, [
            ['', 'Not set'], ['MORNING', 'Morning'], ['AFTERNOON', 'Afternoon']
          ])) +
          field('Time commitment', textInput(b + 'timeCommit', s.timeCommit, { placeholder: 'e.g. before 11:00, none' })) +
          field('Special notes', textArea(b + 'notes', s.notes, { rows: 3 })) +
        '</div>' +

        /* P2R: "Time the customer was last told" is gone. It was a communication
           timestamp driving a live decision, and it was stale the moment it was
           typed. What a driver needs to know is what HSF PROMISED, and that
           comes from the approved route — it is shown, never typed. */
        (promiseWords(s)
          ? '<div class="card"><h2 class="h">Promised</h2><p class="lead">' + esc(promiseWords(s)) + '</p></div>'
          : '') +

        (function () {
          var missing = stopIncomplete(s);
          return missing.length
            ? btn('Choose: ' + missing.join(' · '), 'goto-stop', 'btn--primary btn--big', { id: s.id }, true)
            : btn('SAVE STOP', 'goto-stop', 'btn--primary btn--big', { id: s.id });
        })() +
        btn('Delete this stop', 'delete-stop', 'btn--ghost', { id: s.id })
    };
  };

  /* ---------- Stop flow ---------- */

  /* THE APPROVED PROMISE, IN WORDS (P2R). Sent by the server as numbers, parsed
     there by the same parser the planner and the approval use, so the phone never
     becomes a second opinion about what a customer was promised. */
  function promiseWords(s) {
    if (!s || s.promiseOpenMin === null || s.promiseOpenMin === undefined) return '';
    var o = minutesToHHMM(s.promiseOpenMin), c = minutesToHHMM(s.promiseCloseMin);
    if (s.promiseKind === 'BEFORE') return 'Done by ' + fmtTime12(c);
    if (s.promiseKind === 'AFTER') return 'Not before ' + fmtTime12(o);
    return 'Between ' + fmtTime12(o) + ' and ' + fmtTime12(c);
  }

  /* DOES TODAY'S LIVE ESTIMATE BREAK THE PROMISE? Window start is the earliest
     allowed ARRIVAL; window end is the latest allowed COMPLETION. A customer with
     no hard window has no promise to break, so there is nothing to call about —
     the ETA text is the whole conversation. */
  function promiseBreach(s, arrivalHHMM) {
    if (!s || s.promiseOpenMin === null || s.promiseOpenMin === undefined) return null;
    var arr = hhmmToMinutes(arrivalHHMM);
    if (arr === null) return null;
    var service = Number(s.serviceMinutes) > 0 ? Number(s.serviceMinutes) : 0;
    if (arr < s.promiseOpenMin) return { kind: 'EARLY', by: s.promiseOpenMin - arr };
    if (arr + service > s.promiseCloseMin) return { kind: 'LATE', by: arr + service - s.promiseCloseMin };
    return null;
  }

  /* ---- Step wizard (v4): one primary decision per screen ----
     The delivery is a deterministic sequence of small steps. BACK moves to
     the logical prior HSF step (never browser history) and never erases data:
     every answer lives in its own field, so walking backward and forward
     again simply re-shows what was already saved. */

  var STEP_LABELS = {
    navigate: 'Navigate & send ETA', parked: 'Park', card: 'Review customer',
    presentQ: 'Customer here?', absent: 'Absent customer', agenda: 'The agenda',
    placement: 'Placement', moisture: 'Moisture demo', count: 'Count & deliver',
    photomatch: 'Photo match', cleanup: 'Cleanup', photo: 'Completion photo',
    final: 'Talk with customer',
    video: 'Absent video', payment: 'Payment', review: 'Review',
    pullaway: 'Pull away', complete: 'Complete update'
  };

  var STEP_GROUPS = [
    { id: 'arrive', label: 'Arrive', steps: ['navigate', 'parked', 'card'] },
    { id: 'customer', label: 'Customer', steps: ['presentQ', 'absent', 'agenda'] },
    { id: 'deliver', label: 'Deliver', steps: ['placement', 'moisture', 'count', 'photomatch', 'cleanup', 'photo', 'final', 'video'] },
    { id: 'pay', label: 'Pay', steps: ['payment'] },
    { id: 'review', label: 'Review', steps: ['review'] },
    { id: 'done', label: 'Done', steps: ['pullaway', 'complete'] }
  ];

  /* IS THERE MONEY TO COLLECT AT THIS DOOR (5.0H.79).
   *
   * The server decided this at approve time and froze it beside the amount.
   * The phone reads that decision. The fallback is for a route downloaded by an
   * older build, which has no such field: deriving it from the frozen amount
   * gives exactly the answer the server would have given.
   *
   * NOT a truthiness test on the displayed amount. `amountDue` is a dollar
   * STRING, and "0.00" is truthy — reading it that way is how a free delivery
   * came to ask a customer how they would like to pay nothing.
   */
  /* ONE TRIP OF A SPLIT ORDER (order-split-trips-1). An order bigger than the truck comes in trips by
     the same driver; the server says which trip this stop is and whether it is the one that collects. */
  function tripWords(s) {
    var v = s && s.visit;
    return v && v.count > 1 && v.index ? 'Trip ' + v.index + ' of ' + v.count : '';
  }
  function isEarlierTrip(s) {
    var v = s && s.visit;
    return !!(v && v.count > 1 && !v.final);
  }
  /* Another trip of this order comes after this one: an earlier planner trip, or the $0 first truckload of a
     hand-split order (the server's later_trip_follows). */
  function laterTripFollows(s) {
    return isEarlierTrip(s) || !!(s && s.laterTripFollows);
  }
  /* What a stop with nothing to collect says. An earlier trip is not free: it is paid on the last trip. */
  function noPayWords(s) {
    if (!isEarlierTrip(s)) return 'NO PAYMENT DUE';
    var c = s.visit.orderAmountDueCents;
    return 'NO PAYMENT ON THIS TRIP — payment' + (c ? ' ($' + money(fromCents(c)) + ')' : '') + ' is on the last trip';
  }
  function paymentDue(s) {
    var o = String((s && s.paymentObligation) || '');
    if (o === 'NO_PAYMENT_DUE') return false;
    if (o === 'PAYMENT_DUE') return true;
    /* NO FROZEN DECISION MEANS COLLECT. The first version fell back to "an
       amount of exactly zero is free" — and an UNCOUNTED CUSTOM order prices to
       $0.00 until the pieces are counted (money-zero-due.test.mjs says so in its
       first line). On this phone a deliberately free make-good and a paying
       custom order nobody has counted yet both display as "0.00", so the phone
       cannot tell them apart and must not try. Only the server, which knows
       whether a person set the price to zero, may decide a stop is free. */
    return true;
  }

  function isMakeGood(s) {
    return String((s && s.workKind) || '') === 'MAKE_GOOD';
  }

  function stepSequence(s) {
    var seq = ['navigate', 'parked', 'card', 'presentQ'];
    if (s.flow.present === false) {
      seq.push('absent');
      seq = seq.concat(['count', 'photomatch', 'cleanup', 'video', 'payment', 'review', 'pullaway', 'complete']);
    } else {
      /* v4.6: the completion photo and the final customer conversation are
         distinct moments — finish the delivery work, THEN go back to the
         customer. */
      /* THE AGENDA AT THE DOOR (release-c-1, owner 2026-10-16): "the agenda is said as soon as they walk up to the
         door, the first time they see the customer". Its own step, first, before placement. */
      seq = seq.concat(['agenda', 'placement', 'moisture', 'count', 'photomatch', 'cleanup', 'photo', 'final', 'payment', 'review', 'pullaway', 'complete']);
    }
    /* THE REVIEW IS ASKED ON THE LAST TRIP ONLY (release-c-1, owner 2026-10-16). An earlier trip of the same order,
       planner-split or hand-split, has no review step; the last trip asks. */
    if (laterTripFollows(s)) {
      seq = seq.filter(function (x) { return x !== 'review'; });
    }
    if (s.pkg === 'CUSTOM') {
      seq = seq.filter(function (x) { return x !== 'photomatch'; });
    }
    /* A FREE DELIVERY HAS NO PAYMENT STEP AT ALL (5.0H.79).
     *
     * Not a payment step that says "$0.00" and lets him through — the step is
     * removed. That is what makes the fix real rather than cosmetic: with no
     * step there is no method to choose, no gate demanding one, no UNPAID, and
     * nothing recorded about a payment that was never owed.
     *
     * Everything else about the stop is unchanged. He still delivers it, still
     * counts it, still photographs it, still finishes it, and it still counts
     * as his work. */
    if (!paymentDue(s)) {
      seq = seq.filter(function (x) { return x !== 'payment'; });
    }
    return seq;
  }

  /* SWITCH A STOP TO "THE CUSTOMER IS HERE" WITHOUT LOSING THE DRIVER'S PLACE
     (FR1, 2026-09-25).

     The absent record stays: every flag it holds describes something that
     happened. What changes is the path ahead, and he lands where the work is:
       - still deciding (presentQ / absent): Placement, the conversation that
         is now possible;
       - mid-delivery (count, photo match, cleanup): the same step;
       - on the absent video: the completion photo, then showing the customer;
       - payment, review, pull away, complete: the same step, and the review
         ask becomes the in-person one.
     A stop he had marked MOVED ON is live again, because the reason it was
     moved on (nobody there to ask) is no longer true. Money is untouched. */
  var MOVED_ON_ISSUE = 'Absent customer, insufficient placement/access information';
  function switchToPresent(s) {
    var from = s.flow.step;
    s.flow.present = true;
    if (s.status === 'SKIPPED') {
      s.status = 'PENDING';
      s.result.completedAt = null;
      if (String(s.result.issue || '').trim() === MOVED_ON_ISSUE) s.result.issue = '';
    }
    var land = from;
    if (from === 'presentQ' || from === 'absent') land = 'agenda';
    else if (from === 'video') land = s.flow.checks.photo ? 'final' : 'photo';
    var seq = stepSequence(s);
    if (seq.indexOf(land) === -1) land = 'agenda';
    s.flow.step = land;
    var far = seq.indexOf(s.flow.far);
    if (far === -1 || far < seq.indexOf(land)) s.flow.far = land;
  }

  /* v4.6 tap reduction: steps whose ONLY requirement is the confirmation the
     driver just tapped advance on their own. BACK stays visible, everything
     stays saved, and un-ticking never auto-moves anyone. Only fires when the
     confirm is the step's own gate — never from a different screen. */
  /* DP1 (2026-09-30): a stop was 30 taps and 3 typed fields, measured, and most of the taps
     confirmed something the driver had just done on the same screen: tick, then CONTINUE. The
     steps below now move on by themselves once their one answer is given, exactly like moisture
     and cleanup always did. The answers are the same answers; only the extra CONTINUE is gone.
     Payment is NOT on this list: its amount is typed after the method, and leaving the screen on
     the method tap would skip it. */
  var AUTO_ADVANCE = {
    card: ['cardReviewed', 'enoughWood'],
    agenda: ['agenda'],
    placement: ['placement'],
    moisture: ['moisture'],
    count: ['delivered'],
    cleanup: ['cleanup'],
    photo: ['photo'],
    final: ['shown']
  };
  function stepAutoAdvance(s, key) {
    var keys = AUTO_ADVANCE[s.flow.step];
    if (!keys || keys.indexOf(key) === -1) return;
    var on = s.flow.step === 'card' ? s.flow[key] : s.flow.checks[key];
    if (!on || !stepGate(s).ok) return;
    var seq = stepSequence(s);
    var i = seq.indexOf(s.flow.step);
    if (i !== -1 && i < seq.length - 1) s.flow.step = seq[i + 1];
  }

  /* The same move for a step whose answer is a choice rather than a tick (DP1): the photo match
     and the review. Only from that step, only when its gate is satisfied, never backwards. */
  function stepAdvanceIfDone(s, step) {
    if (s.flow.step !== step || !stepGate(s).ok) return;
    var seq = stepSequence(s);
    var i = seq.indexOf(step);
    if (i !== -1 && i < seq.length - 1) s.flow.step = seq[i + 1];
  }

  /* v4.6 tab-resume model: `flow.far` is the furthest step the driver has
     actually reached. Earlier tabs are VIEW/EDIT — jumping back never resets,
     and the stepper can jump forward again to any step already reached. */
  function stepFarSync(s) {
    var seq = stepSequence(s);
    var si = seq.indexOf(s.flow.step);
    var fi = seq.indexOf(s.flow.far);
    if (si === -1) return;
    if (fi === -1 || si > fi) { s.flow.far = s.flow.step; saveShift(); }
  }

  /* THE GROUPS THIS PARTICULAR STOP HAS (5.0H.79).
   *
   * A free delivery has no payment step, so it has no Pay group. Everything
   * that indexes groups must use the SAME list, or the tabs after Pay shift by
   * one and jump-group sends the driver to the wrong screen. One function
   * returns the list; every caller takes its index from that. */
  function groupsFor(s) {
    /* ...and a trip after which another trip of the order follows has no Review group (release-c-1). */
    var later = laterTripFollows(s);
    return STEP_GROUPS.filter(function (g) {
      return (g.id !== 'pay' || paymentDue(s)) && (g.id !== 'review' || !later);
    });
  }

  function stepGroupIndex(step, s) {
    var list = s ? groupsFor(s) : STEP_GROUPS;
    for (var i = 0; i < list.length; i++) {
      if (list[i].steps.indexOf(step) !== -1) return i;
    }
    return 0;
  }

  function stepperHtml(s) {
    /* A STOP WITH NO PAYMENT SHOWS NO PAY STEP (5.0H.79). Leaving "Pay" in the
       progress bar of a free delivery is a small lie the driver has to resolve
       for himself, and it is the kind that makes a person hunt for a screen
       that does not exist. */
    var groups = groupsFor(s);
    var curG = stepGroupIndex(s.flow.step, s);
    var farG = stepGroupIndex(s.flow.far || s.flow.step, s);
    if (farG < curG) farG = curG;
    return '<nav class="stepper" aria-label="Delivery progress">' + groups.map(function (g, i) {
      var cls = i < curG ? 'step step--done' : (i === curG ? 'step step--now' : 'step');
      var reachable = i <= farG;
      return '<button type="button" class="' + cls + '"' + (reachable ? '' : ' disabled style="opacity:.45"') +
        ' data-act="jump-group" data-id="' + esc(s.id) + '" data-group="' + i + '">' +
        esc(g.label) + '</button>';
    }).join('') + '</nav>';
  }

  /* Persistent quick tools for every active stop: the package photo, the
     review QR, and the operator — one tap away without cluttering the task. */
  /* Opens the full-screen order (not a data-act: showing it records nothing). */
  function showOrderButtonHtml(s) {
    return '<button type="button" class="btn btn--ghost btn--sm zoom-order-btn" data-zoom-order="' + esc(s.id) + '">' +
      'Show the customer their order</button>';
  }

  function quickToolsHtml(s) {
    return '<div class="qtools">' +
      btn('PACKAGE<br>PHOTO', 'qt-photo', '', { id: s.id }) +
      btn('QR<br>CODES', 'qt-qrcodes', '', { id: s.id }) +
      phoneAction('CALL<br>OPERATOR', settings.operatorPhone, '') +
      '</div>' +
      showOrderButtonHtml(s) +
      (s.status === 'PENDING'
        ? btn('Customer wants to change the order', 'goto-change', 'btn--quiet btn--sm', { id: s.id })
        : '');
  }

  /* NOT HOME IS AN EXPECTATION, NOT A MODE THAT TAKES THINGS AWAY (FR1, 2026-09-25).

     Owner rule: "Customer not home" (orders.expected_home, or the driver's own
     NO at "Is the customer here?") says what we EXPECT at the door. Customers
     come out anyway: back from a walk, woken by the truck, home early. The
     absent branch used to leave the driver with no customer card, no call or
     text, no notes, and one way back to a normal delivery: tapping the tab he
     was already on, which nobody knew, and which then wiped the knock, call,
     text and video record and sent him back to Placement even with the wood
     already stacked.

     So every absent-branch screen carries this panel: one tap to carry on with
     the customer (switchToPresent, which keeps everything already recorded),
     and the card itself one more tap away (who, where, call, text, placement,
     notes, amount due, how they like to pay, review). Payment and the review
     step were never removed from the absent branch; they stay exactly as they
     are, and the review ask becomes the in-person one once he switches. */
  function doorReadyHtml(s) {
    if (!s || !s.flow || s.flow.present !== false) return '';
    if (s.status === 'CANCELED' || s.status === 'COMPLETE') return '';
    var dueC = stopDueCents(s);
    var rows = [
      ['Customer', s.name || '—'],
      ['Address', s.address || '—'],
      ['Phone', s.phone || 'No number on this stop'],
      ['Placement / access', s.placement || 'None entered'],
      ['Notes', s.notes || '—'],
      ['Amount due', !paymentDue(s) ? noPayWords(s)
        : (isFillStop(s) && !customCountFinal(s) ? 'Final price: TBD — set by the actual count'
        : (dueC ? '$' + money(fromCents(dueC)) : (s.pkg === 'CUSTOM' ? 'Priced from the count' : 'Not set')))],
      ['Payment if known', s.payMethodKnown || '—'],
      ['Review', s.reviewStatus === 'ASK' ? 'ASK FOR REVIEW' : (s.reviewStatus === 'ALREADY' ? 'ALREADY REVIEWED' : '—')]
    ];
    return '<div class="card doorready" data-door-ready="' + esc(s.id) + '">' +
      '<p class="doorready-q"><strong>Customer came to the door?</strong> ' +
        'Switch and carry on with them. Nothing you recorded is lost.</p>' +
      btn('THE CUSTOMER IS HERE', 'customer-here', 'btn--ok', { id: s.id }) +
      '<details class="help doorready-more"><summary>Customer card, contact and payment</summary>' +
        '<div class="help-body">' +
          '<dl class="kvlist">' + rows.map(function (r) {
            return '<div class="kv"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
          }).join('') + '</dl>' +
          '<div class="btn-row" style="margin-top:10px">' +
            phoneAction('Call customer', s.phone, 'btn--quiet btn--sm') +
            smsAction('Text customer', s.phone, 'btn--quiet btn--sm') +
            btn('QR codes', 'qt-qrcodes', 'btn--quiet btn--sm', { id: s.id }) +
          '</div>' +
        '</div>' +
      '</details>' +
    '</div>';
  }

  /* v4.6 CUSTOMER VIEW: a huge, bright, clutter-free thing to hand over.
     White background for scan contrast; one small fallback line; Close. */
  function customerViewHtml(imgSrc, imgAlt, caption, fallbackHtml) {
    return '<div style="background:#fff;border-radius:14px;padding:14px 10px;text-align:center">' +
      '<img data-zoom="1" src="' + imgSrc + '" alt="' + esc(imgAlt) + '" style="width:100%;max-width:440px;display:block;margin:0 auto">' +
      '<p style="margin:10px 0 0;font-size:15px;font-weight:800;letter-spacing:.06em;color:#333">' + esc(caption) + '</p>' +
      (fallbackHtml ? '<p class="small" style="margin:6px 0 0;color:#555">' + fallbackHtml + '</p>' : '') +
      '</div>' +
      '<p class="small muted center" style="margin-top:10px">Turn the screen brightness up and hold it steady for the customer.</p>';
  }

  /* Primary-action bar: dominant CONTINUE in the thumb zone plus an obvious
     in-app BACK that steps to the logical prior HSF step. */
  function stepBar(s, label, disabled, act, extra) {
    var seq = stepSequence(s);
    var idx = seq.indexOf(s.flow.step);
    var back = idx > 0
      ? '<button type="button" class="btn btn--ghost" data-act="step-back" data-id="' + esc(s.id) + '" style="flex:0 0 30%">&#8249; BACK</button>'
      : '';
    var d = { id: s.id };
    if (extra) Object.keys(extra).forEach(function (k) { d[k] = extra[k]; });
    return '<div class="btn-row">' + back + btn(label, act || 'step-next', 'btn--primary', d, disabled) + '</div>';
  }

  /* Gate for leaving each step. Data is never erased by movement; gates only
     decide whether CONTINUE is enabled. */
  function stepGate(s) {
    var f = s.flow;
    switch (f.step) {
      case 'navigate': return {
        ok: !!f.etaTextSent,
        why: 'Read the arrival time in Maps/Waze, send the ETA text, confirm it sent'
      };
      case 'parked': return { ok: f.parked };
      case 'card': return { ok: f.cardReviewed && f.enoughWood, why: 'Confirm the card and enough wood' };
      case 'presentQ': return { ok: f.present !== null, why: 'Answer whether the customer is here' };
      case 'absent': return {
        ok: f.infoSufficient === true && (f.expectedAbsence === true || f.absentTextSent),
        why: 'Finish the absent-customer decision'
      };
      /* The agenda said out loud, all five points, is its own step at the door (release-c-1); placement follows. */
      case 'agenda': return { ok: !!f.checks.agenda, why: 'Tick all five agenda points' };
      case 'placement': return { ok: !!f.checks.placement, why: 'Confirm the placement' };
      case 'moisture': return { ok: !!f.checks.moisture, why: 'Say it and let them test a piece' };
      case 'count': return {
        ok: !!(f.checks.delivered && f.checks.neat) && countSatisfied(s) &&
            (s.pkg !== 'CUSTOM' || f.customFinal),
        why: s.pkg === 'FRESHMAN' ? 'Record the exact count'
           : isFillStop(s) ? 'Fill the space, then SPACE FULL and confirm the actual count'
           : s.pkg === 'CUSTOM' ? 'Set the final count when the customer says stop'
           : 'Record the count and confirm delivery'
      };
      case 'photomatch': return { ok: visualSatisfied(s), why: 'Match the official photo' };
      case 'cleanup': return { ok: !!f.checks.cleanup, why: 'Confirm cleanup' };
      case 'photo': return { ok: !!f.checks.photo, why: 'Take the completion photo first' };
      case 'final': return { ok: !!f.checks.shown, why: 'Show the customer the finished result' };
      case 'video': return {
        ok: SOP.VIDEO_STEPS.every(function (v) { return !!f.videoChecks[v.id]; }) && f.videoSent && !!f.checks.photo,
        why: 'Finish and send the video'
      };
      case 'payment': {
        var r = s.result;
        var ok = !!r.payMethod && !(r.payMethod === 'ZELLE' && (!settings.zelleRecipient || !r.zelleNameConfirmed));
        var whyPay = !r.payMethod ? 'Choose a payment status'
          : (!settings.zelleRecipient ? 'Zelle is not set up on this phone — pick another method'
             : 'Confirm the recipient name first');
        return { ok: ok, why: whyPay };
      }
      case 'review': {
        var rr = s.result;
        /* Never blocks beyond recording what actually happened. v4.6: ASKED
           also needs the follow-up answer — skipping it silently dropped the
           review link from the thank-you text for customers who wanted it. */
        var okR = !!rr.reviewOutcome &&
          !(rr.reviewOutcome === 'NOT ASKED' && !String(rr.issue || '').trim()) &&
          !(rr.reviewOutcome === 'ASKED' && !rr.reviewDetail);
        var whyR = rr.reviewOutcome === 'NOT ASKED' ? 'A reason is required'
          : (rr.reviewOutcome === 'ASKED' && !rr.reviewDetail) ? 'Pick what happened after you asked'
          : 'Handle the review';
        return { ok: okR, why: whyR };
      }
      case 'pullaway': return { ok: f.pulledAway };
      case 'complete': return { ok: true };
      default: return { ok: true };
    }
  }

  /* THE ORDER, READ ONLY, THE NIGHT BEFORE (release-c-1, owner 2026-10-16: "the driver should be able to view the
     customer's order the night before, read only, not an edit screen"). What he will deliver and what the customer
     asked for, nothing to type, tick or change: no Edit card, no Change order, no Call, no ETA. The one control
     opens the same order full screen. */
  function orderReadOnlyHtml(s) {
    var lines = stopLines(s);
    var fee = stopSurchargeCents(s);
    var rows = [
      [lines.length > 1 ? 'Packages' : 'Package', lines.length > 1
        ? lines.map(function (l) { return (l.quantity > 1 ? l.quantity + ' × ' : '') + lineLabel(l); }).join('\n')
        : pkgLabel(s)],
      ['Pieces', isFillStop(s) ? 'Fill the space' : (totalPieces(s) ? String(totalPieces(s)) : 'Not set')],
      ['Service', s.service === 'DUMPED' ? 'Dumped' : (s.service === 'STACKED' ? 'Stacked' : (s.service || 'Not set'))],
      fee > 0 ? ['Delivery fee', '$' + money(fromCents(fee))] : null,
      [paymentDue(s) ? 'Amount due' : 'Payment', amountDueWords(s).replace(/\s*\u2014\s*/g, ', ')],
      tripWords(s) ? ['Trip', tripWords(s)] : null,
      s.windowPart ? ['Window', s.windowPart] : null,
      s.timeCommit ? ['Time promise', s.timeCommit] : null,
      s.expectedHome ? ['Expected home', s.expectedHome] : null
    ].filter(Boolean);
    return '<div class="card orderview" data-stop-preview="1" data-order-readonly="' + esc(s.id) + '">' +
      '<div class="card-head"><h3>' + esc(s.name || 'Customer') + '</h3></div>' +
      (s.address ? '<p class="lead orderview-addr">' + esc(s.address) + '</p>' : '') +
      '<dl class="kvlist">' + rows.map(function (r) {
        return '<div class="kv"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]).replace(/\n/g, '<br>') + '</dd></div>';
      }).join('') + '</dl>' +
      (s.placement ? '<div class="note note--info" style="margin-top:12px"><strong>Placement / access:</strong> ' + esc(s.placement) + '</div>' : '') +
      (s.notes ? '<div class="note" style="margin-top:0"><strong>Notes:</strong> ' + esc(s.notes) + '</div>' : '') +
      '<button type="button" class="btn btn--ghost btn--sm zoom-order-btn" data-zoom-order="' + esc(s.id) + '">Show full screen</button>' +
    '</div>';
  }

  /* The Amount due row, said one way wherever it is shown (the card and the full-screen order). */
  function amountDueWords(s, overridden) {
    var dueC = stopDueCents(s);
    return !paymentDue(s)
      ? noPayWords(s)
      : (isFillStop(s) && !customCountFinal(s)
        ? 'Final price: TBD — set by the actual count'
        : (dueC ? '$' + money(fromCents(dueC)) + (overridden ? ' (order total override)' : '')
              : (s.pkg === 'CUSTOM' ? 'Priced from the count on site' : 'Not set')));
  }

  function customerCardHtml(s) {
    var dueC = stopDueCents(s);
    var overridden = String(s.amountDue || '').trim() &&
      stopStdPriceCents(s) !== null && toCents(parseMoney(s.amountDue)) !== stopStdPriceCents(s);
    var lines = stopLines(s);
    var rows = [
      /* Named "Packages" and listed one per row when there is more than one —
         a driver loading the truck needs to see two things, not the word
         MIXED. */
      [lines.length > 1 ? 'Packages' : 'Package',
        lines.length > 1
          ? lines.map(function (l) {
              return (l.quantity > 1 ? l.quantity + ' × ' : '') + lineLabel(l);
            }).join('<br>')
          : pkgLabel(s)],
      isFillStop(s)
        ? ['Pieces', 'Fill the space — actual count set at SPACE FULL']
        : ['Total pieces', totalPieces(s) ? String(totalPieces(s)) : '—'],
      ['Service', s.service || '—'],
      /* AMOUNT DUE, AND THE FREE CASE SAID PLAINLY (5.0H.79).

         `dueC` of 0 is falsy, so a complimentary CUSTOM make-good fell into the
         CUSTOM branch and read "Priced from the count on site" — which tells
         the Driver to work out a price and collect it, at the one door where he
         must do neither. The obligation decides this row now. */
      ['Amount due', amountDueWords(s, overridden)],
      ['Review', laterTripFollows(s) ? 'On the last trip' : (s.reviewStatus === 'ASK' ? 'ASK FOR REVIEW' : (s.reviewStatus === 'ALREADY' ? 'ALREADY REVIEWED' : '—'))],
      ['Expected home', s.expectedHome || '—'],
      ['Payment if known', s.payMethodKnown || '—'],
      ['Window', s.windowPart || '—'],
      ['Time commitment', s.timeCommit || '—']
    ];
    return '<div class="card">' +
      '<div class="card-head"><h3>' + esc(s.name || 'Unnamed stop') + '</h3>' +
        '<span class="pill ' + (s.service === 'DUMPED' ? 'pill--warn' : 'pill--out') + '">' + esc(s.service) + '</span></div>' +
      (s.address ? '<p class="small muted">' + esc(s.address) + '</p>' : '') +
      fillTargetHtml(s) +
      /* WHAT KIND OF JOB THIS IS, above everything else (5.0H.79).
       *
       * A make-good is physically an ordinary delivery — same wood, same
       * stacking, same care — so nothing here changes how he does the work.
       * What changes is what he says at the door and the fact that nobody is
       * paying him for it, and both of those are worth knowing BEFORE he starts
       * rather than discovering at the end.
       *
       * Deliberately no reference value, no discount, no revenue: those are
       * back-office concepts and a customer can read a phone. */
      (isMakeGood(s)
        ? '<div class="note note--brand" style="margin-top:10px">' +
            '<strong>MAKE-GOOD.</strong> HSF owes this customer this delivery. ' +
            'Do the job exactly as normal.</div>'
        : '') +
      (tripWords(s)
        ? '<div class="note note--brand" data-trip="' + esc(tripWords(s)) + '" style="margin-top:10px">' +
            '<strong>' + esc(tripWords(s).toUpperCase()) + '.</strong> This order is more than your truck ' +
            'carries at once. Bring ' + esc(pkgLabel(s)) + ' on this trip' +
            (s.visit.orderItemsSummary ? ' (the whole order is ' + esc(s.visit.orderItemsSummary) + ')' : '') + '.</div>'
        : '') +
      (!paymentDue(s)
        ? (isEarlierTrip(s)
          ? '<div class="note note--ok" data-pay-later="1" style="margin-top:8px">' +
              '<strong>' + esc(noPayWords(s)) + '.</strong> Do not collect anything now. ' +
              'There is no payment step on this trip.</div>'
          : '<div class="note note--ok" style="margin-top:8px">' +
              '<strong>NO PAYMENT DUE.</strong> Do not collect anything. ' +
              'There is no payment step on this stop.</div>')
        : '') +
      '<dl class="kvlist">' + rows.map(function (r) {
        return '<div class="kv"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
      }).join('') + '</dl>' +
      (s.placement ? '<div class="note note--info" style="margin-top:12px"><strong>Placement / access:</strong> ' + esc(s.placement) + '</div>' : '') +
      (s.notes ? '<div class="note" style="margin-top:0"><strong>Notes:</strong> ' + esc(s.notes) + '</div>' : '') +
      /* GATE 3 (5.0H.16): correcting the LINES, not swapping the order.

         "Change order" replaces one package with another, which for a mixed
         order cannot say which of two lines moved. This edits the lines the
         customer actually changed and lets the server reprice. It only appears
         for a stop that is connected to the Operator, because a correction
         with nowhere to go is a form that lies. */
      (s.sharedStopId
        ? '<div class="btn-row" style="margin-top:12px">' +
            btn('CORRECT WHAT THEY TOOK', 'stop-correct-items', 'btn--dark',
              { stop: s.id }) +
          '</div>'
        : '') +
      correctionSheetHtml(s) +
      '<div class="btn-row" style="margin-top:12px">' +
        btn('Edit card', 'goto-stopedit', 'btn--quiet btn--sm', { id: s.id }) +
        btn('Change order', 'goto-change', 'btn--quiet btn--sm', { id: s.id }) +
        phoneAction('Call customer', s.phone, 'btn--quiet btn--sm') +
      '</div>' +
      '</div>';
  }

  /* The correction sheet, rendered inline under the customer card so the
     driver never leaves the stop they are standing at. */
  function correctionSheetHtml(s) {
    if (!window.HSF || !HSF.shared || !HSF.shared.correctionState) return '';
    var c = HSF.shared.correctionState();
    if (!c || c.stopId !== s.id) return '';
    var st = HSF.shared.correctionStatus ? HSF.shared.correctionStatus() : {};
    var PKGS = ['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM'];

    return '<div class="card card--brand" style="margin-top:12px">' +
      '<h3 class="h3">What did they actually take?</h3>' +
      '<p class="small muted">Change only the line that changed. The Operator’s ' +
        'price comes back from the office — you do not work it out.</p>' +
      c.lines.map(function (l, i) {
        return '<div class="corrline">' +
          '<select class="tkfield" data-corr="package" data-index="' + i + '">' +
            PKGS.map(function (k) {
              var meta = SOP.PACKAGE_META[k];
              return '<option value="' + k + '"' + (l.package === k ? ' selected' : '') + '>' +
                esc(meta ? meta.label : k) + '</option>';
            }).join('') +
          '</select>' +
          /* type="text" with a numeric keypad rather than type="number": the
             spinner is fiddly with gloves on, and a number input ignores
             setSelectionRange, so tapping in and typing over the old value
             appends instead of replacing it — "1" plus "2" became "21". */
          '<input type="text" inputmode="numeric" pattern="[0-9]*" class="tkfield corrqty" ' +
            'data-corr="quantity" data-index="' + i + '" value="' + esc(l.quantity || 1) + '" ' +
            'aria-label="How many">' +
          (l.package === 'CUSTOM'
            ? '<input type="text" inputmode="numeric" pattern="[0-9]*" class="tkfield" ' +
              'data-corr="custom_pieces" data-index="' + i + '" ' +
              'value="' + esc(l.custom_pieces || '') + '" placeholder="pieces" ' +
              'aria-label="Pieces">'
            : '') +
          (c.lines.length > 1
            ? '<button type="button" class="btn btn--ghost corrx" data-act="corr-remove" ' +
              'data-index="' + i + '" aria-label="Remove this line">Remove</button>'
            : '') +
        '</div>';
      }).join('') +
      '<button type="button" class="btn btn--ghost btn--sm" data-act="corr-add">' +
        'ADD ANOTHER PACKAGE</button>' +
      field('What changed?', '<input type="text" data-corr="reason" ' +
        'value="' + esc(c.reason || '') + '" ' +
        'placeholder="They swapped the Sophomore for a second Junior">') +
      (st.error ? '<div class="note note--warn"><strong>' + esc(st.error) + '</strong></div>' : '') +
      (st.sync === 'PENDING SYNC'
        ? '<div class="note note--warn">Saved on this phone. It goes up when you have signal.</div>'
        : '') +
      '<div class="btn-row">' +
        '<button type="button" class="btn btn--primary btn--big" data-act="corr-save">' +
          (st.sync === 'SAVING' ? 'SAVING…' : 'SAVE THE CORRECTION') + '</button>' +
        '<button type="button" class="btn btn--quiet" data-act="corr-cancel">Cancel</button>' +
      '</div>' +
    '</div>';
  }

  Screens.stop = function (id) {
    var s = getStop(id);
    if (!s) return notFound();

    if (s.status === 'CANCELED') {
      return {
        title: s.name || 'Stop',
        showBack: true,
        html:
          '<div class="note note--danger"><strong>CANCELED</strong>' + (s.canceledAfterUnload ? ' after unloading began (major exception)' : '') + ' — no delivery, payment, or review happens, and no COMPLETE message is sent.</div>' +
          (s.change && s.change.original
            ? '<dl class="kvlist card"><div class="kv"><dt>Original order</dt><dd>' +
              esc(describeOrder(s.change.original.pkg, s.change.original.customDesc, s.change.original.amountDue, s.change.original.service)) + '</dd></div></dl>' : '') +
          '<h2 class="h">Order change update</h2>' +
          msgBlock(buildOrderChangeMessage(s)) +
          '<div class="btn-row">' +
            btn('Copy', 'change-copy', 'btn--dark', { id: s.id }) +
            btn('Share', 'change-share', 'btn--primary', { id: s.id }) +
          '</div>' +
          btn('Back to the route', 'goto-stops', 'btn--primary')
      };
    }

    /* Completed stop → summary with EDIT access; edits create CORRECTIONs. */
    if (s.status === 'COMPLETE' && !s.reopened) {
      return renderCompletedSummary(s);
    }

    var driftHtml = '';
    if (s.status === 'PENDING' && s.std && s.std.rev !== (settings.pkgRev || 1) && !s.stdDriftAck) {
      driftHtml =
        '<div class="note note--warn"><strong>HSF standards changed since this stop was created.</strong> ' +
        'This stop keeps the standard it started with unless you deliberately update it.' +
        '<div class="btn-row" style="margin-top:10px">' +
          btn('USE ORIGINAL STOP STANDARD', 'std-keep', 'btn--dark btn--sm', { id: s.id }) +
          btn('UPDATE TO NEW STANDARD', 'std-update', 'btn--ghost btn--sm', { id: s.id }) +
        '</div></div>';
    }

    var reopenedHtml = s.reopened
      ? '<div class="note note--warn small"><strong>EDITING A COMPLETED STOP.</strong> Changes create a CORRECTION for the operator. ' +
        btn('Done editing — review the correction', 'correction-review', 'btn--quiet btn--sm', { id: s.id }) + '</div>'
      : '';

    /* v4.6 migrations: in-flight 4.4 stops split their old combined final
       step; the furthest-reached marker starts at the current step. */
    if (s.flow.step === 'final' && !s.flow.checks.photo) s.flow.step = 'photo';
    stepFarSync(s);

    var body = '';
    switch (s.flow.step) {
      case 'navigate': body = renderStepNavigate(s); break;
      case 'parked': body = renderStepParked(s); break;
      case 'card': body = renderStepCard(s); break;
      case 'presentQ': body = renderStepPresentQ(s); break;
      case 'absent': body = renderAbsent(s); break;
      case 'agenda': body = renderStepAgenda(s); break;
      case 'placement': body = renderStepPlacement(s); break;
      case 'moisture': body = renderStepMoisture(s); break;
      case 'count': body = renderStepCount(s); break;
      case 'photomatch': body = renderStepPhotoMatch(s); break;
      case 'cleanup': body = renderStepCleanup(s); break;
      case 'photo': body = renderStepPhoto(s); break;
      case 'final': body = renderStepFinal(s); break;
      case 'video': body = renderStepVideo(s); break;
      case 'payment': body = renderPayment(s); break;
      case 'review': body = renderReview(s); break;
      case 'pullaway': body = renderStepPullaway(s); break;
      case 'complete': body = renderStepComplete(s); break;
      default: body = renderStepNavigate(s);
    }

    /* The order looked at the night before is read only (release-c-1): no progress bar to jump into, no tools. */
    if (body.readOnly) return { title: s.name || 'Stop', showBack: true, html: body.html, actionbar: body.actionbar || '' };
    return {
      title: s.name || 'Stop',
      showBack: true,
      html: stepperHtml(s) +
        (s.flow.parked ? quickToolsHtml(s) : '') +
        doorReadyHtml(s) +
        driftHtml + reopenedHtml + changedFromNote(s) + correctionPendingNote(s) + body.html,
      actionbar: body.actionbar || ''
    };
  };

  /* A CORRECTION THIS DRIVER PROPOSED THAT NOBODY HAS DECIDED YET (P2R).
     The stop still shows what was APPROVED; this says a different answer is with
     the Operator, so the driver is not surprised by either outcome. */
  function correctionPendingNote(s) {
    var p = s && s.correctionPending;
    if (!p) return '';
    return '<div class="note note--info"><strong>WAITING ON THE OPERATOR</strong><br>' +
      'You said this should be ' + esc(p.proposed || 'different') +
      (p.proposed_amount_display ? ' (' + esc(p.proposed_amount_display) + ')' : '') +
      '. Until they decide, this stop shows what was approved. Record what the customer actually pays.</div>';
  }

  /* ----- Step renderers: one primary decision per screen ----- */

  /* A. NAVIGATE / SEND ETA - happens while still parked at the previous
     location. The service timer does NOT start here. */
  function renderStepNavigate(s) {
    var f = s.flow;
    var told = f.mapsArrival ? addMinutes(f.mapsArrival, 5) : '';

    /* CALL WHEN THE PROMISE IS AT RISK (P2R, 2026-09-21).
       This compared the new ETA with the time the customer was "last told" — a
       field the driver typed or the previous ETA text filled in, which is a
       stale communication timestamp making a live decision. It now compares the
       live estimate with the window HSF actually PROMISED. */
    var breach = told ? promiseBreach(s, told) : null;
    var callBanner = '';
    if (breach) {
      callBanner =
        '<div class="alarm"><h3>CALL THE CUSTOMER</h3>' +
          '<p>You will get there at ' + esc(fmtTime12(told)) + '. They were promised <strong>' +
          esc(promiseWords(s)) + '</strong>' +
          (breach.kind === 'LATE'
            ? ' — this runs about <strong>' + breach.by + ' minutes</strong> past it.'
            : ' — this is about <strong>' + breach.by + ' minutes</strong> early.') +
          ' A text is not enough when a promise moves.</p>' +
          phoneAction('Call ' + esc(s.name || 'customer'), s.phone, '') +
        '</div>';
    }

    var etaText = '';
    if (told) {
      var defaultText = SOP.MESSAGES.preArrival({
        partOfDay: partOfDay(told, true),
        title: s.title,
        /* The WHOLE name: the template picks the greeting (recorded title + last name, else the first name). */
        name: s.name,
        driver: shift.driverName || '[DRIVER NAME]',
        eta: fmtTime12(told) || '[ETA]'
      });
      var text = f.prearrivalText === null ? defaultText : f.prearrivalText;
      /* v4.6: an edited text must never carry an invisible stale ETA. */
      var staleEta = f.prearrivalText !== null && f.prearrivalText.indexOf(fmtTime12(told)) === -1;
      etaText =
        '<h2 class="h" style="margin-top:16px">3. Send the customer their ETA</h2>' +
        '<div class="note note--info small">' +
          'Navigation arrival: ' + esc(fmtTime12(f.mapsArrival)) + '<br>' +
          'HSF customer buffer: <strong>+5 min</strong> (intentional — small delays never make you late)<br>' +
          'Text customer: <strong>' + esc(fmtTime12(told)) + '</strong>' +
        '</div>' +
        (staleEta
          ? '<div class="note note--danger small"><strong>The text below does not say ' + esc(fmtTime12(told)) +
            '.</strong> The arrival time changed after you edited it — fix the time in the text, or reset it.</div>'
          : '') +
        lastNameFlagHtml(s) +
        textArea('stop.' + s.id + '.flow.prearrivalText', text, { rows: 5 }) +
        btn(staleEta ? 'RESET TO CURRENT ETA' : 'Reset to standard wording', 'prearrival-reset',
          staleEta ? 'btn--primary btn--sm' : 'btn--quiet btn--sm', { id: s.id }) +
        rereadHtml('Check the name and the arrival time.') +
        '<div class="btn-row" style="margin-top:10px">' +
          btn('Copy', 'prearrival-copy', 'btn--dark', { id: s.id }) +
          btn('TEXT CUSTOMER', 'prearrival-text', 'btn--primary', { id: s.id }) +
        '</div>' +
        /* ONE TAP FOR ONE FACT (DP1). "ETA TEXT SENT" was a tick and then START DRIVING; the
           button below now says both, and is the only way to start driving, so the sent text is
           still stated by the driver every time. */
        '<p class="small muted">Sent it? The button below records that and starts the drive. ' +
          netTag('Needs signal') + '</p>';
    }

    /* TOMORROW'S CUSTOMER, LOOKED AT THE NIGHT BEFORE (4.20.14). Who and where, and nothing that starts the
       drive or texts the customer: an ETA sent at 9 PM for a Friday morning is a wrong text to a real person. */
    if (routeDayAhead() && !shift.startedAt) {
      return {
        readOnly: true,
        html: orderReadOnlyHtml(s) +
          '<div class="note note--info"><strong>' + esc(notYetWords()) + '</strong> ' +
            'Tonight, just get ready for it.</div>',
        actionbar: prepareButtonHtml('btn--primary')
      };
    }

    /* v4.6: navigation with no address is a dead end — surface the fix. */
    if (!String(s.address || '').trim()) {
      return {
        html:
          '<div class="card">' +
            '<div class="card-head"><h3>' + esc(s.name || 'Next stop') + '</h3>' +
              '<span class="pill pill--out">' + esc(s.service) + '</span></div>' +
          '</div>' +
          '<div class="alarm"><h3>ADDRESS NEEDED</h3>' +
            '<p>Navigation and the ETA text need the customer’s address before anything else can happen.</p></div>',
        actionbar: btn('ENTER ADDRESS', 'goto-stopedit', 'btn--primary btn--big', { id: s.id })
      };
    }

    return {
      html:
        '<div class="card">' +
          '<div class="card-head"><h3>' + esc(s.name || 'Next stop') + '</h3>' +
            '<span class="pill pill--out">' + esc(s.service) + '</span></div>' +
          '<p class="lead" style="font-size:19px">' + esc(s.address) + '</p>' +
          '<p class="small muted">' + (tripWords(s) ? '<strong data-trip="' + esc(tripWords(s)) + '">' + esc(tripWords(s)) + '</strong> · ' : '') +
            esc(pkgLabel(s)) + (dueWords(s) ? ' · ' + esc(dueWords(s)) : '') +
            (isEarlierTrip(s) ? ' · payment on the last trip' : '') + '</p>' +
        '</div>' +
        '<h2 class="h">1. Open navigation</h2>' +
        mapButtonsHtml(s.address, true) +
        '<h2 class="h" style="margin-top:16px">2. Read the arrival time while parked</h2>' +
        '<div class="field-2">' +
          field('MAPS/WAZE ARRIVAL TIME', textInput('stop.' + s.id + '.flow.mapsArrival', f.mapsArrival, { type: 'time' })) +
        '</div>' +
        (promiseWords(s) ? '<p class="small">Promised: <strong>' + esc(promiseWords(s)) + '</strong></p>' : '') +
        callBanner +
        etaText +
        '<div class="note small">The stop timer does not start until you park at the customer.</div>',
      actionbar: stepBar(s, f.etaTextSent ? 'START DRIVING' : (told ? 'ETA TEXT SENT — START DRIVING' : 'Send the ETA text first'),
        !(f.etaTextSent || told), 'start-driving', f.etaTextSent ? null : { sent: 1 })
    };
  }

  function renderStepParked(s) {
    return {
      html:
        '<div class="alarm"><h3>PARK FIRST</h3>' +
          '<ol style="padding-left:20px;margin:8px 0;text-align:left">' +
            '<li>Drive until you are about 2\u20133 houses away.</li>' +
            '<li>Pull over and park safely, out of the road.</li>' +
            '<li>Then use the button below \u2014 the customer card comes next.</li>' +
          '</ol></div>' +
        '<p class="sub center">The button below marks the start of this delivery in HSF timing.</p>' +
        helpBlock('More detail \u2014 HSF timing',
          'The moment you confirm you are parked, this stop\u2019s service time starts. HSF uses these times to plan future routes. Later corrections never change the original times.'),
      actionbar: stepBar(s, 'TAP TO CONFIRM: I AM PARKED SAFELY', false, 'flow-park')
    };
  }

  /* ENOUGH WOOD IS ALREADY KNOWN (DP1) when the driver confirmed this stop's load on the truck
     at the barn (LOAD READY, or the one-load day's "loaded" item), nothing about this order has
     changed since, and a TRUCK IS FULL report did not leave its wood behind. Otherwise it is
     asked, exactly as before. */
  function enoughWoodKnown(s) {
    if (!s || (s.change && s.change.status === 'RECORDED')) return false;
    var n = stopLoad(s);
    var st = loadState(n);
    if ((st.truckFullLeft || []).indexOf(s.sharedStopId) !== -1) return false;
    if (loadConfirmed(n)) return true;
    return loadCount() === 1 && !!shift.startChecklist.load;
  }

  /* THE CARD AND THE FIRST QUESTION ON ONE SCREEN (DP1). Reading the card was a tick, enough wood
     another, then a screen asking whether the customer is here. The card is on screen while the
     driver answers, so answering is the review; enough wood is asked only when the barn did not
     already settle it. */
  function renderStepCard(s) {
    var f = s.flow;
    var woodKnown = enoughWoodKnown(s);
    var woodOk = !!f.enoughWood || woodKnown;
    return {
      html:
        customerCardHtml(s) +
        (woodKnown
          ? '<p class="small muted">Enough wood: yes \u2014 this load was confirmed on the truck at the barn.</p>'
          : checkRow('enoughWood', 'TAP TO CONFIRM: I have enough wood for this stop', f.enoughWood, 'flow-check', {
              data: { id: s.id }, required: true, hint: 'If unsure, reload rather than risk an incomplete delivery.'
            })) +
        '<h3 class="h3 center" style="margin:14px 0 10px;font-size:22px">Is the customer here?</h3>' +
        btn('YES', 'flow-present', 'btn--ok btn--big', { id: s.id, v: 'yes' }, !woodOk) +
        btn('NO', 'flow-present', 'btn--dark btn--big', { id: s.id, v: 'no' }, !woodOk) +
        '<div class="note" style="margin-top:12px">This stop is marked <strong>Expected home: ' + esc(s.expectedHome) + '</strong> on the route.</div>',
      actionbar: f.present === null ? '' :
        (function () { var g = stepGate(s); return stepBar(s, g.ok ? 'CONTINUE' : (g.why || 'CONTINUE'), !g.ok); })()
    };
  }

  function renderStepPresentQ(s) {
    return {
      html:
        '<h3 class="h3 center" style="margin:10px 0 18px;font-size:24px">Is the customer here?</h3>' +
        btn('YES', 'flow-present', 'btn--ok btn--big', { id: s.id, v: 'yes' }) +
        btn('NO', 'flow-present', 'btn--dark btn--big', { id: s.id, v: 'no' }) +
        '<div class="note" style="margin-top:18px">This stop is marked <strong>Expected home: ' + esc(s.expectedHome) + '</strong> on the route.</div>' +
        helpBlock('More detail — absent customers',
          'If the customer told HSF ahead of time that they would not be home: do not knock, call, or wait. If the placement and access information is sufficient and safe, complete the delivery normally, record the absent-customer video, send the operator a finished photo, and update payment and review status.'),
      actionbar: s.flow.present === null ? '' : stepBar(s, 'CONTINUE', false)
    };
  }

  /* IN THEIR FACE (owner 2026-10-15: "Hey, did you say this stuff? The agenda statement is really important."), and
     FIRST (owner 2026-10-16: said at the door, the first time he sees the customer). The words are on the screen,
     big, not folded away; the step moves on when all five points are ticked. */
  function renderStepAgenda(s) {
    return {
      html: agendaPointsHtml(s),
      actionbar: (function () { var g = stepGate(s); return stepBar(s, g.ok ? 'CONTINUE' : (g.why || 'CONTINUE'), !g.ok); })()
    };
  }

  function renderStepPlacement(s) {
    var f = s.flow;
    return {
      html:
        (s.placement ? '<div class="note note--info"><strong>Placement / access:</strong> ' + esc(s.placement) + '</div>' : '') +
        checkRow('placement', 'TAP TO CONFIRM: exact placement confirmed with the customer',
          !!f.checks.placement, 'flow-work-check', { data: { id: s.id }, required: true }),
      actionbar: (function () { var g = stepGate(s); return stepBar(s, g.ok ? 'CONTINUE' : (g.why || 'CONTINUE'), !g.ok); })()
    };
  }

  function renderStepMoisture(s) {
    var f = s.flow;
    return {
      html:
        sayThisHtml('moisture', SOP.MESSAGES.moistureExample) +
        '<p class="small">The customer picks any piece and <strong>uses the meter themselves</strong>. You show them where to test. Seasoned wood reads <strong>around 20% or less</strong>.</p>' +
        checkRow('moisture', 'I SAID IT AND THE CUSTOMER TESTED A PIECE', !!f.checks.moisture, 'flow-work-check', { data: { id: s.id }, required: true }) +
        helpBlock('More detail: rain, a high reading, why the customer holds the meter',
          'Do this before unloading whenever practical. The customer chooses any random already-split seasoned piece and PERSONALLY takes the reading with your guidance, never you alone, and never a fresh-splitting step at their house. This is the HSF differentiator: we verify seasoning in front of the customer instead of asking them to trust the claim, with both moisture testing and batch burn testing.\n\nIf a piece reads high, consider recent rain or surface moisture, remove that piece from the delivery, and let them test another. If it is raining, explain that rain can temporarily affect surface readings.'),
      actionbar: (function () { var g = stepGate(s); return stepBar(s, g.ok ? 'CONTINUE' : (g.why || 'CONTINUE'), !g.ok); })()
    };
  }

  function renderStepCount(s) {
    var f = s.flow;
    return {
      html:
        countBlock(s) +
        '<div class="hr"></div>' +
        /* One tap (DP1): the wood is off the truck, counted, and stacked or dumped neatly. The
           count itself is still entered above and still gates this step. */
        checkRow('delivered', 'TAP TO CONFIRM: delivered, counted carefully, and stacked / dumped neatly',
          !!(f.checks.delivered && f.checks.neat), 'flow-work-check', { data: { id: s.id } }) +
        changeOrderButton(s),
      actionbar: (function () { var g = stepGate(s); return stepBar(s, g.ok ? 'CONTINUE' : (g.why || 'CONTINUE'), !g.ok); })()
    };
  }

  function renderStepPhotoMatch(s) {
    var g = stepGate(s);
    return {
      html: photoMatchBlock(s),
      actionbar: stepBar(s, g.ok ? 'CONTINUE' : 'TAP MATCHES TO CONTINUE', !g.ok)
    };
  }

  function renderStepCleanup(s) {
    var f = s.flow;
    return {
      html:
        '<div class="note note--info">Leave the area better than you found it: loose bark, chips, dirt and debris around the stack, unloading area, and path. Clean it with a blower or broom (your own broom or blower).</div>' +
        checkRow('cleanup', 'TAP TO CONFIRM: area cleaned with my blower or broom', !!f.checks.cleanup, 'flow-work-check', { data: { id: s.id } }),
      actionbar: (function () { var g = stepGate(s); return stepBar(s, g.ok ? 'CONTINUE' : (g.why || 'CONTINUE'), !g.ok); })()
    };
  }

  /* Completion photo: taken in the normal Camera app, texted to the
     Operator. Sending can stay PENDING with no signal - the route continues
     and a persistent reminder follows the stop until confirmed sent. */
  function photoBlockHtml(s) {
    var f = s.flow;
    /* TAKEN AND SENT IS ONE TAP (DP1). It was three: photo taken, photo sent, CONTINUE. With
       no signal the photo is still recorded as taken and the stop stays flagged PHOTO PENDING
       until it is sent, exactly as before. */
    if (!f.checks.photo) {
      return checkRow('photo', 'TAP TO CONFIRM: COMPLETION PHOTO TAKEN AND TEXTED TO THE OPERATOR', false, 'flow-photo', {
          data: { id: s.id, v: 'sent' }, required: true,
          hint: 'One attractive photo of the finished delivery, from the normal Camera app, texted to ' +
            (settings.operatorPhone || '(404) 555-0188') + '.'
        }) +
        btn('No signal? Photo taken \u2014 send it later', 'flow-photo', 'btn--quiet btn--sm', { id: s.id, v: 'later' });
    }
    return checkRow('photo', 'TAP TO CONFIRM: TAKE COMPLETION PHOTO (normal Camera app)', !!f.checks.photo, 'flow-work-check', {
        data: { id: s.id }, required: true, hint: 'One attractive photo of the finished delivery.'
      }) +
      (f.checks.photo
        ? '<div class="card" style="margin-top:10px"><h2 class="h">Send photo to Operator</h2>' +
          '<p class="lead" style="font-size:19px">' + esc(settings.operatorPhone || '(404) 555-0188') + '</p>' +
          '<p class="small muted">Text/iMessage it from the Camera roll. ' + netTag('Needs signal') + '</p>' +
          checkRow('photoSent', 'TAP TO CONFIRM: PHOTO SENT TO OPERATOR', !!f.photoSent, 'flow-absent-check', { data: { id: s.id }, needsNet: true }) +
          (!f.photoSent ? '<div class="note note--warn small"><strong>No signal? Continue.</strong> The stop stays flagged PHOTO PENDING until you confirm it sent.</div>' : '') +
          '</div>'
        : '');
  }

  function pendingPhotoStops() {
    return shift.stops.filter(function (s) {
      return s.flow.checks.photo && !s.flow.photoSent && s.status !== 'CANCELED';
    });
  }

  function pendingPhotoNoteHtml() {
    var list = pendingPhotoStops();
    if (!list.length) return '';
    return '<div class="note note--danger"><strong>PHOTO PENDING SEND</strong> for ' +
      list.map(function (s) { return esc(s.name || 'a stop'); }).join(', ') +
      ' — text it to the Operator at ' + esc(settings.operatorPhone || '(404) 555-0188') + ' when you have signal.</div>';
  }

  /* v4.6: the completion photo is its own step \u2014 the delivery work ends
     here, and the record exists before any look/amount discussion starts. */
  function renderStepPhoto(s) {
    var g = stepGate(s);
    return {
      html:
        '<div class="note note--info"><strong>FINISH THE DELIVERY.</strong> Before you get the customer, take the completion photo of the finished result.</div>' +
        photoBlockHtml(s),
      actionbar: stepBar(s, g.ok ? 'CONTINUE \u2014 TALK WITH THE CUSTOMER' : g.why, !g.ok)
    };
  }

  function renderStepFinal(s) {
    var f = s.flow;
    var g = stepGate(s);
    return {
      html:
        '<div class="alarm"><h3>NOW GO BACK TO THE CUSTOMER</h3>' +
          '<p>The delivery work is done. Show the finished result, mention one genuine above-and-beyond, and make reasonable adjustments.</p></div>' +
        checkRow('shown', 'TAP TO CONFIRM: showed the result, explained above-and-beyond, made reasonable changes', !!f.checks.shown, 'flow-work-check', { data: { id: s.id } }) +
        helpBlock('Above and beyond \u2014 find one genuine way',
          'Find one genuine way you left the customer or the property better than expected, and say it. Examples:\n' +
          '\u2022 Neat, stable stacking\n' +
          '\u2022 Raised the wood off the ground\n' +
          '\u2022 Cleaned the area with the blower/broom\n' +
          '\u2022 Organized their older wood\n' +
          '\u2022 Moved a harmless obstacle (a bike, a toy) out of the way\n' +
          '\u2022 Solved a placement or access problem\n' +
          '\u2022 Any other reasonable helpful act\n\n' +
          'Only report something TRUE \u2014 it is not limited to this list.') +
        btn('CUSTOMER SAYS IT LOOKS WRONG / SHORT', 'qt-dispute', 'btn--ghost', { id: s.id }),
      actionbar: stepBar(s, g.ok ? 'CONTINUE TO PAYMENT' : g.why, !g.ok)
    };
  }

  function renderStepVideo(s) {
    var f = s.flow;
    return {
      html:
        '<p class="sub">Aim for 30 to 60 seconds. Speak naturally — this is not a script-reading exercise.</p>' +
        SOP.VIDEO_STEPS.map(function (v) {
          return checkRow(v.id, v.text, !!f.videoChecks[v.id], 'flow-video-check', { data: { id: s.id } });
        }).join('') +
        '<div class="note note--info" style="margin-top:12px">After sending the video, ask one plain question:<br><strong>“' +
          esc(SOP.MESSAGES.reviewRequestVideo) + '”</strong></div>' +
        checkRow('videoSent', 'TAP TO CONFIRM: I sent the video to the customer', f.videoSent, 'flow-absent-check', { data: { id: s.id }, needsNet: true }) +
        photoBlockHtml(s),
      actionbar: stepBar(s, 'CONTINUE TO PAYMENT', !stepGate(s).ok)
    };
  }

  function renderStepPullaway(s) {
    return {
      html:
        '<div class="alarm"><h3>PULL AWAY FIRST</h3>' +
          '<p>Pull a few houses away and park safely, out of the customer’s direct view, before you touch the phone.</p></div>',
      actionbar: stepBar(s, 'TAP TO CONFIRM: I HAVE PULLED AWAY AND PARKED SAFELY', false, 'flow-pulledaway')
    };
  }

  /* ----- Load-by-load running counter ----- */

  /* Resolve which loads array a counter action targets: a stop section, or
     the standalone custom-order helper on the current shift. */
  function resolveCounter(d) {
    if (d.scope === 'quick') {
      /* Deliberately isolated: the quick counter feeds nothing. It is not a
         delivery count, it never becomes a capacity observation, and it never
         leaves the phone. */
      if (!shift.quickCount) shift.quickCount = { loads: [], adj: 0 };
      if (!Array.isArray(shift.quickCount.loads)) shift.quickCount.loads = [];
      return {
        arr: shift.quickCount.loads,
        adj: shift.quickCount.adj || 0,
        setAdj: function (v) { shift.quickCount.adj = v; }
      };
    }
    if (d.scope === 'loadcheck') {
      if (!shift.loadCheck) shift.loadCheck = { loads: [], adj: 0, reported: false, skipped: false };
      if (!Array.isArray(shift.loadCheck.loads)) shift.loadCheck.loads = [];
      return {
        arr: shift.loadCheck.loads,
        adj: shift.loadCheck.adj || 0,
        setAdj: function (v) { shift.loadCheck.adj = v; }
      };
    }
    /* THE BARN COUNT OF ONE COUNT LOAD (5.0H.81F). Kept on that load, so a
       recount after a page reload is the same count. The first touch of the
       counter is when counting began. */
    if (d.scope === 'barn') {
      var bs = loadState(parseInt(d.id, 10) || activeLoad());
      if (!bs.barnCount) bs.barnCount = { loads: [], adj: 0 };
      if (!Array.isArray(bs.barnCount.loads)) bs.barnCount.loads = [];
      if (!bs.countStartedAt) bs.countStartedAt = new Date().toISOString();
      return {
        arr: bs.barnCount.loads,
        adj: bs.barnCount.adj || 0,
        setAdj: function (v) { bs.barnCount.adj = v; }
      };
    }
    if (d.scope === 'calc') {
      if (!Array.isArray(shift.calcLoads)) shift.calcLoads = [];
      return {
        arr: shift.calcLoads,
        adj: shift.calcAdj || 0,
        setAdj: function (v) { shift.calcAdj = v; }
      };
    }
    var s = getStop(d.id);
    if (!s) return null;
    var sec = parseInt(d.sec, 10) || 0;
    if (!Array.isArray(s.flow.loads[sec])) s.flow.loads[sec] = [];
    return {
      arr: s.flow.loads[sec],
      adj: s.flow.adj[sec] || 0,
      setAdj: function (v) { s.flow.adj[sec] = v; }
    };
  }

  /* One wheelbarrow at a time: record each load immediately instead of
     holding a big number in your head. */
  function loadCounterHtml(opts) {
    var arr = opts.loads || [];
    var adj = opts.adj || 0;
    var total = sumLoads(arr, adj);
    var d = { scope: opts.scope, id: opts.id || '', sec: opts.sec === undefined ? 0 : opts.sec };
    var inputId = 'loadin-' + d.scope + '-' + d.id + '-' + d.sec;

    var history = '';
    if (arr.length || adj !== 0) {
      history = '<div class="loadhist">' +
        arr.map(function (n, i) {
          return '<div class="loadrow"><span>Load ' + (i + 1) + ': <strong>' + n + '</strong></span>' +
            '<button type="button" class="loadrow-x" data-act="load-remove" data-scope="' + d.scope + '" data-id="' + esc(d.id) + '" data-sec="' + d.sec + '" data-idx="' + i + '" aria-label="Remove load ' + (i + 1) + '">&#10005;</button></div>';
        }).join('') +
        (adj !== 0 ? '<div class="loadrow"><span class="muted">Quick adjustments: <strong>' + (adj > 0 ? '+' : '') + adj + '</strong></span></div>' : '') +
        '</div>';
    }

    return '<div class="counter">' +
      '<div class="counter-value">' + total + '</div>' +
      '<div class="counter-target">Running total' + (opts.target ? ' · target ' + opts.target : '') +
        (opts.exact ? ' · EXACT count required' : '') + '</div>' +
      '</div>' +
      '<div class="loadentry">' +
        '<label class="field-label" for="' + inputId + '">THIS LOAD / WHEELBARROW</label>' +
        '<div class="loadentry-row">' +
          '<input type="number" inputmode="numeric" min="1" id="' + inputId + '" placeholder="0"' +
            ' data-loaddraft="' + inputId + '" value="' + esc(loadDraft(inputId)) + '">' +
          '<button type="button" class="btn btn--primary" data-act="load-add" data-scope="' + d.scope + '" data-id="' + esc(d.id) + '" data-sec="' + d.sec + '" data-input="' + inputId + '">ADD TO TOTAL</button>' +
        '</div>' +
      '</div>' +
      history +
      '<div class="counter-btns" style="margin-top:10px">' +
        btn('+1', 'load-adj', 'btn--dark', { scope: d.scope, id: d.id, sec: d.sec, n: 1 }) +
        btn('+5', 'load-adj', 'btn--dark', { scope: d.scope, id: d.id, sec: d.sec, n: 5 }) +
        btn('+10', 'load-adj', 'btn--dark', { scope: d.scope, id: d.id, sec: d.sec, n: 10 }) +
        btn('&minus;1', 'load-adj', 'btn--ghost', { scope: d.scope, id: d.id, sec: d.sec, n: -1 }) +
        btn('&minus;5', 'load-adj', 'btn--ghost', { scope: d.scope, id: d.id, sec: d.sec, n: -5 }) +
        (arr.length ? btn('Undo load', 'load-undo', 'btn--ghost', { scope: d.scope, id: d.id, sec: d.sec }) :
                      btn('Reset', 'load-reset', 'btn--ghost', { scope: d.scope, id: d.id, sec: d.sec })) +
      '</div>' +
      (practiceState.active
        ? '<div class="note note--info small" style="margin-top:10px"><strong>READ THIS — how the counter works:</strong> count ONE wheelbarrow at a time (your own wheelbarrow). Type (or +/−) this load’s pieces, tap <strong>ADD TO TOTAL</strong>, deliver it, repeat. The running total builds load by load — that is what protects the count.</div>'
        : '') +
      btn('SET TOTAL — I already have a reliable count', 'load-settotal', 'btn--quiet btn--sm', { scope: d.scope, id: d.id, sec: d.sec }) +
      (arr.length ? btn('Reset count', 'load-reset', 'btn--quiet btn--sm', { scope: d.scope, id: d.id, sec: d.sec }) : '');
  }

  /* ----- Package visual control ----- */

  /* Counts must actually be recorded (Driver Update 1):
     Freshman exact; Sophomore/Junior/Senior sections and Custom nonzero. */
  function countSatisfied(s) {
    var p = stdPk(s);
    if (s.pkg === 'FRESHMAN') return stopSectionTotal(s, 0) === p.FRESHMAN.count;
    if (s.pkg === 'SENIOR') {
      for (var i = 0; i < sectionCount(s); i++) if (stopSectionTotal(s, i) <= 0) return false;
      return true;
    }
    return stopSectionTotal(s, 0) > 0;
  }

  /* A recorded count far from target is probably a miscount: force a recheck
     affirmation before MATCHES, but never hard-block on the number alone —
     wood size varies and the photo is the final control. */
  var RECHECK_TOLERANCE = 0.15;
  function materiallyOff(total, target) {
    return target > 0 && total > 0 && Math.abs(total - target) / target > RECHECK_TOLERANCE;
  }

  /* FILL MY SPACE COUNT (0082). Fill the rack, then SPACE FULL, then confirm the actual count
     stacked; the price comes from that count exactly as LD-1 prices CUSTOMER SAID STOP. The
     estimate is shown once, secondary, and is never a target, a stop condition or a price.
     CUSTOMER SAID STOP stays available for a customer who is there and says stop. */
  function fillCountBlock(s) {
    var f = s.flow;
    var pk = stdPk(s);
    var total0 = stopSectionTotal(s, 0);
    var baseC = customTotalCentsNow(total0, pk);
    var dueC = serviceCents(s, baseC);
    var feeC = stopSurchargeCents(s);
    var out = fillTargetHtml(s) +
      '<div class="note note--info"><strong>Fill the space completely.</strong> Count each load as you stack it. ' +
        'The estimate is not a limit — keep going until the rack/space is full or the truck is empty.</div>' +
      loadCounterHtml({ scope: 'stop', id: s.id, sec: 0, loads: f.loads[0], adj: f.adj[0] });
    if (!f.customFinal && f.spaceFullAsk && total0 > 0) {
      return out +
        '<div class="card" id="spaceFullConfirm">' +
          '<div class="card-head"><h3>SPACE FULL</h3><span class="pill pill--brand">Confirm</span></div>' +
          '<p class="mb0"><strong>Actual count stacked: ' + total0 + ' pieces.</strong></p>' +
          '<p class="small muted">Wrong? Fix the count above first. The price is worked out from this number.</p>' +
          btn('CONFIRM ACTUAL COUNT: ' + total0 + ' PIECES', 'space-full-confirm', 'btn--primary btn--big', { id: s.id }) +
          btn('Not full yet — keep filling', 'space-full-cancel', 'btn--ghost', { id: s.id }) +
        '</div>';
    }
    if (!f.customFinal) {
      return out + (total0 > 0
        ? btn('SPACE FULL — SET ACTUAL COUNT (' + total0 + ')', 'space-full', 'btn--primary btn--big', { id: s.id }) +
          '<p class="small muted center">When the rack/space is full. The price is worked out from the actual count. ' +
            'This does not record a customer’s approval.</p>' +
          btn('CUSTOMER SAID STOP — SET FINAL COUNT (' + total0 + ')', 'custom-final', 'btn--ghost', { id: s.id }) +
          '<p class="small muted center">Only if the customer is there and tells you to stop.</p>'
        : '<div class="note note--warn small">Record the loads as you fill. When the space is full, SPACE FULL sets the actual count.</div>');
    }
    return out +
      '<dl class="kvlist" style="margin-top:12px" data-fill-final="' + esc(s.id) + '">' +
        '<div class="kv"><dt><strong>Actual count</strong></dt><dd><strong>' + total0 + ' pieces</strong></dd></div>' +
        '<div class="kv"><dt>Set by</dt><dd>' + (f.finalBy === 'CUSTOMER_SAID_STOP' ? 'Customer said stop' : 'SPACE FULL (driver)') + '</dd></div>' +
        '<div class="kv"><dt>' + esc(Pricing.customSegmentLabel(total0, pk)) +
          ' ($' + esc(money(fromCents(Pricing.customRateCents(total0, pk)))) + '/pc)</dt><dd>$' + esc(money(fromCents(baseC))) + '</dd></div>' +
        (dueC !== baseC ? '<div class="kv"><dt>Less 2.5% (pre-selected dump)</dt><dd>&minus;$' + esc(money(fromCents(baseC - dueC))) + '</dd></div>' : '') +
        (feeC ? '<div class="kv"><dt>Long-distance fee (accepted)</dt><dd>$' + esc(money(fromCents(feeC))) + '</dd></div>' : '') +
        '<div class="kv"><dt><strong>Final price</strong></dt><dd><strong>' +
          (s.sharedStopId && !paymentDue(s) ? esc(noPayWords(s))
            : '$' + esc(money(fromCents(s.sharedStopId ? stopDueCents(s) : dueC + feeC)))) + '</strong></dd></div>' +
      '</dl>' +
      '<div class="note note--ok small">Count wrong? Adjust it above — the price recalculates. ' +
        (f.present === false ? 'Nobody home to pay? Choose <strong>UNPAID</strong> at payment; HSF follows up.' : '') + '</div>';
  }

  /* COUNT step content: the running counter(s), custom pricing, Better Value. */
  function countBlock(s) {
    var f = s.flow;
    var pk = stdPk(s);
    var sections = sectionCount(s);
    var target = stopTargetCount(s, pk);
    var out = '';

    if (s.pkg === 'CUSTOM' && isFillStop(s)) return fillCountBlock(s);

    if (s.pkg === 'CUSTOM') {
      var total0 = stopSectionTotal(s, 0);
      var baseC = customTotalCentsNow(total0, pk);
      var dueC = serviceCents(s, baseC);
      /* LD-1: the exact total here is the same figure the payment screen asks
         for and the server books — an accepted long-distance fee included. */
      var feeC = stopSurchargeCents(s);
      /* Website price is an estimate; the exact operational total is set ON
         SITE, and only once the customer says STOP / the space is filled.
         "Fill my space" and "keep stacking until I say stop" are the same
         service. Count while filling; reveal the exact total at the end;
         adjusting the count afterward recalculates automatically. */
      out +=
        '<div class="note note--info"><strong>Custom order.</strong> Count each load while you fill. The exact total appears when the customer says <strong>STOP</strong> / the space is full — anything they saw online was an estimate.</div>' +
        loadCounterHtml({ scope: 'stop', id: s.id, sec: 0, loads: f.loads[0], adj: f.adj[0] }) +
        (!f.customFinal
          ? (total0 > 0
              ? btn('CUSTOMER SAID STOP — SET FINAL COUNT (' + total0 + ')', 'custom-final', 'btn--primary btn--big', { id: s.id }) +
                '<p class="small muted center">The exact total shows after this. Adjusting the count later recalculates it.</p>'
              : '<div class="note note--warn small">Record the loads as you fill — no total is quoted until the customer says stop.</div>')
          : '<dl class="kvlist" style="margin-top:12px">' +
              '<div class="kv"><dt><strong>Final count</strong></dt><dd><strong>' + total0 + ' pieces</strong></dd></div>' +
              '<div class="kv"><dt>' + esc(Pricing.customSegmentLabel(total0, pk)) +
                ' ($' + esc(money(fromCents(Pricing.customRateCents(total0, pk)))) + '/pc)</dt><dd>$' + esc(money(fromCents(baseC))) + '</dd></div>' +
              (dueC !== baseC ? '<div class="kv"><dt>Less 2.5% (pre-selected dump)</dt><dd>&minus;$' + esc(money(fromCents(baseC - dueC))) + '</dd></div>' : '') +
              (feeC ? '<div class="kv"><dt>Long-distance fee (accepted)</dt><dd>$' + esc(money(fromCents(feeC))) + '</dd></div>' : '') +
              '<div class="kv"><dt><strong>Exact total</strong></dt><dd><strong>$' + esc(money(fromCents(dueC + feeC))) + '</strong></dd></div>' +
            '</dl>' +
            '<div class="note note--ok small">Customer wants more or less? Adjust the count above — the total recalculates.</div>') +
        betterValueHtml(s, total0, pk);
      return out;
    }

    if (s.pkg === 'FRESHMAN') {
      var ft = stopSectionTotal(s, 0);
      out +=
        '<div class="note note--danger"><strong>Freshman is an exact count: ' + target + ' pieces.</strong> Count every piece. The photo is a reference, but the exact count controls.</div>' +
        loadCounterHtml({ scope: 'stop', id: s.id, sec: 0, loads: f.loads[0], adj: f.adj[0], target: target, exact: true }) +
        (ft === target
          ? '<div class="note note--ok"><strong>Exact count recorded.</strong></div>'
          : '<div class="note note--warn">Recorded ' + ft + ' of exactly ' + target + '.</div>');
      return out;
    }

    if (s.pkg === 'SENIOR') {
      out += '<div class="note note--warn"><strong>Senior = three Junior-sized sections</strong> (3 × ' + target +
        ' pieces). Keep a separate count for each section.</div>';
    }

    /* A mixed order with a fill-my-space line: its estimate is not a count target (0082). */
    if (isFillStop(s)) out += fillTargetHtml(s);
    for (var i = 0; i < sections; i++) {
      var label = sections > 1 ? 'Section ' + (i + 1) + ' of ' + sections
        : (isFillStop(s) ? 'Count every piece you deliver' : 'Count toward ~' + target);
      out += '<div class="card">' +
        '<div class="card-head"><h3>' + esc(label) + '</h3></div>' +
        loadCounterHtml({ scope: 'stop', id: s.id, sec: i, loads: f.loads[i], adj: f.adj[i], target: target }) +
        '</div>';
    }

    /* 5.0G — the owner's framing: the customer is buying an AMOUNT of wood, not
       a particular stack shape. Counting is how you get close; the photo is what
       the amount is judged against. */
    if (isFillStop(s)) return out;
    out += '<div class="note note--info small"><strong>GENERAL GOAL: about ' +
      (sections > 1 ? 'the target for each section' : '~' + target) + ' pieces.</strong> ' +
      'Count when it is practical, but the finished amount should match the VOLUME shown in the ' +
      'approved photo on the next step. Stop when you believe what you have delivered meets that ' +
      'photo and that target.</div>';
    return out;
  }

  /* Every distinct standard package on this stop, in the order recorded. A
     mixed order gets a reference photo for EACH type it contains — the driver
     is comparing two different stacks, and one photo cannot answer for both. */
  function stopPhotoPackages(s) {
    var seen = {}, out = [];
    stopLines(s).forEach(function (l) {
      if (l.package === 'CUSTOM' || seen[l.package]) return;
      if (!SOP.PACKAGE_META[l.package]) return;
      seen[l.package] = 1;
      out.push(l.package);
    });
    return out;
  }

  /* PHOTO MATCH step content: reference photo(s) + the MATCHES gate. */
  function photoMatchBlock(s) {
    /* MIXED is not a package, so PACKAGE_META['MIXED'] was undefined and every
       branch below fell through — a mixed order skipped the photo gate
       entirely. The dominant line stands in for the single-package branches;
       the reference strip below shows all of them. */
    var photoPkgs = stopPhotoPackages(s);
    var primary = photoPkgs.length ? photoPkgs[0] : s.pkg;
    var meta = SOP.PACKAGE_META[primary] || SOP.PACKAGE_META[s.pkg];
    if (photoPkgs.length > 1) {
      /* Show every reference the driver has to match, before the gate. */
      var strip = '<div class="note note--info"><strong>' + esc(itemsLabel(s)) +
        '</strong> — check each stack against its own photo.</div>' +
        photoPkgs.map(function (k) {
          var m = SOP.PACKAGE_META[k];
          return '<div class="refphoto"><img src="' + m.photo + '" alt="Official ' +
            esc(m.label) + ' package reference photo"><div class="refphoto-cap">Official ' +
            esc(m.label) + ' reference</div></div>';
        }).join('');
      return strip + photoMatchGate(s, meta);
    }
    return photoMatchGate(s, meta);
  }

  function photoMatchGate(s, meta) {
    var f = s.flow;
    var pk = stdPk(s);
    var sections = sectionCount(s);
    var target = stopTargetCount(s, pk);
    var out = '';

    if (s.pkg === 'FRESHMAN') {
      return '<div class="note note--info">Freshman is controlled by the exact count you recorded. The photo is a reference only.</div>' +
        '<div class="refphoto"><img src="' + meta.photo + '" alt="Official Freshman package reference photo"><div class="refphoto-cap">Official Freshman reference</div></div>';
    }

    if (s.pkg === 'SENIOR') {
      out += '<div class="note note--warn"><strong>Each of the three sections</strong> must match the Junior photo separately.</div>';
    }

    for (var i = 0; i < sections; i++) {
      var label = sections > 1 ? 'Section ' + (i + 1) + ' of ' + sections : null;
      var st = f.visual[i];
      var matched = st === 'MATCHES';
      var secTotal = stopSectionTotal(s, i);
      out += '<div class="card' + (matched ? '' : ' card--brand') + '">' +
        (label ? '<div class="card-head"><h3>' + esc(label) + '</h3>' +
          (matched ? '<span class="pill pill--ok">Matches</span>' : '<span class="pill pill--brand">Open</span>') + '</div>' : '') +
        '<p class="small muted">Recorded count: <strong>' + secTotal + '</strong> · target ~' + target + '</p>' +
        '<div class="refphoto"><img src="' + meta.photo + '" alt="Official ' +
          esc(s.pkg === 'SENIOR' ? 'Junior' : meta.label) + ' package reference photo">' +
          '<div class="refphoto-cap">Official ' + esc(s.pkg === 'SENIOR' ? 'Junior' : meta.label) + ' reference</div></div>' +
        '<p class="lead center" style="font-size:19px">COMPARE THE FINISHED VOLUME TO THIS PHOTO</p>' +
        '<p class="small muted center">Volume reference — how much wood, never an exact rack or stack shape. The customer\u2019s rack or space can be a different height, width, or shape. Materially short? Add wood. Uncertain? Slightly generous beats short.</p>' +
        (secTotal <= 0 ? '<div class="note note--warn small">Record your count first (BACK) — a count is required, then the photo decides.</div>' : '') +
        (st === undefined && secTotal > 0
          ? '<div class="note note--info small">Choose MATCHES or NEEDS ADJUSTMENT before continuing.</div>' : '') +
        optRow('MATCHES', 'visual-set', matched, 'opt--ok', { id: s.id, sec: i, v: 'MATCHES' }) +
        optRow('NEEDS ADJUSTMENT', 'visual-set', st === 'MORE' || st === 'LESS' || st === 'ADJUST', 'opt--danger', { id: s.id, sec: i, v: 'ADJUST' }) +
        (st === 'RECHECK' ?
          '<div class="alarm" style="margin-top:12px"><h3>RECHECK COUNT + PHOTO</h3>' +
            '<p>Your recorded count (' + secTotal + ') is far from the ~' + target + ' target. Re-count the loads and step back to the photo before confirming.</p>' +
            btn('I rechecked the count and the photo still matches', 'visual-confirm', '', { id: s.id, sec: i }) +
          '</div>' : '') +
        ((st === 'MORE' || st === 'LESS' || st === 'ADJUST')
          ? '<div class="note note--warn" style="margin-top:12px"><strong>Adjust, then recheck.</strong> Add or remove wood until the volume matches the photo. If you genuinely cannot tell, be <strong>slightly generous</strong> rather than short. Go BACK to fix the count if pieces moved.</div>' : '') +
        '</div>';
    }

    out += helpBlock('Why? — the visual standard',
      'The count gets you close. The official package photo is the final visual control for Sophomore and Junior deliveries. Customers are buying based on these package representations. Match them as closely as practical, and when uncertain, err slightly generous rather than short.\n' +
      'Do not add a separate automatic 5 to 10 pieces after the visual match. The generosity is already built into the standard.');

    return out;
  }

  /* "Buy more, pay less": shown when the custom count is close to the next
     standard package. Never forced. */
  function betterValueHtml(s, total, pk) {
    if (s.bvDismissed) return '';
    var bv = Pricing.betterValue(total, pk);
    if (!bv) return '';
    var label = SOP.PACKAGE_META[bv.pkg].label;
    return '<div class="card card--brand" style="margin-top:12px">' +
      '<div class="card-head"><h3>BETTER VALUE</h3><span class="pill pill--brand">Buy more, pay less</span></div>' +
      '<p>Add <strong>' + bv.addPieces + ' piece' + (bv.addPieces === 1 ? '' : 's') + '</strong> and move to the <strong>' +
        esc(label) + '</strong> for only <strong>$' + esc(money(fromCents(bv.addCents))) + ' more</strong>.</p>' +
      btn('UPGRADE TO ' + esc(label.toUpperCase()), 'bv-upgrade', 'btn--primary', { id: s.id, v: bv.pkg }) +
      btn('KEEP CUSTOM', 'bv-keep', 'btn--ghost btn--sm', { id: s.id }) +
      '</div>';
  }

  function visualSatisfied(s) {
    /* This read PACKAGE_META['MIXED'] for a mixed stop, found nothing, and
       returned true — so the photo gate was skipped on exactly the orders that
       need it most. It now gates on the packages actually present. */
    var pkgs = stopPhotoPackages(s);
    var meta = SOP.PACKAGE_META[pkgs.length ? pkgs[0] : s.pkg];
    if (!meta || !meta.visualGate) return true;
    var sections = sectionCount(s);
    for (var i = 0; i < sections; i++) {
      if (s.flow.visual[i] !== 'MATCHES') return false;
    }
    return true;
  }

  /* ----- Order changes at the delivery (v3) -----
     One first-class flow for upgrade / downsize / cancel / switch-to-custom /
     stacked-dumped changes. Price-changing or cancelling changes are gated
     behind explicit operator approval. The old inline stacked/dumped toggle
     was folded in here so the rules exist in exactly one place. */

  function appendIssue(cur, txt) {
    cur = String(cur || '').trim();
    if (!cur || cur.toUpperCase() === 'NONE') return txt;
    if (cur.indexOf(txt) !== -1) return cur;
    return cur + '; ' + txt;
  }

  function pkgPriceCents(k) {
    if (k === 'SENIOR') return seniorPriceCentsNow();
    var p = settings.packages[k];
    return p ? toCents(p.price) : 0;
  }

  function describeOrder(pkg, customDesc, amountDue, service) {
    var label = pkg === 'CUSTOM' ? (customDesc || 'Custom order')
      : (SOP.PACKAGE_META[pkg] ? SOP.PACKAGE_META[pkg].label : pkg);
    return label + ' ' + service + (String(amountDue || '').trim() ? ' $' + money(parseMoney(amountDue)) : '');
  }

  function changeOrderButton(s) {
    if (s.change && s.change.status === 'RECORDED') return changedFromNote(s);
    return btn('Customer wants to change the order', 'goto-change', 'btn--quiet btn--sm', { id: s.id });
  }

  function changedFromNote(s) {
    var c = s.change;
    if (!c || c.status !== 'RECORDED' || !c.original) return '';
    return '<div class="note note--warn small"><strong>CHANGED FROM ' +
      esc(describeOrder(c.original.pkg, c.original.customDesc, c.original.amountDue, c.original.service)) +
      '</strong> — recorded, operator updated via Outbox. ' +
      btn('Change again', 'goto-change', 'btn--quiet btn--sm', { id: s.id }) + '</div>';
  }

  function buildOrderChangeMessage(s) {
    var c = s.change;
    if (!c) return '';
    var orig = c.original || { pkg: s.pkg, customDesc: s.customDesc, amountDue: s.amountDue, service: s.service };
    var from = describeOrder(orig.pkg, orig.customDesc, orig.amountDue, orig.service);
    var to, svc, amt;
    if (c.type === 'CANCEL') {
      to = 'CANCELED'; svc = orig.service; amt = '$0.00';
    } else if (c.type === 'SERVICE') {
      to = orig.pkg === 'CUSTOM' ? (orig.customDesc || 'Custom order') : SOP.PACKAGE_META[orig.pkg].label;
      svc = c.newService;
      amt = c.newAmount ? '$' + money(parseMoney(c.newAmount)) : (c.newService === 'DUMPED' ? '$' + money(parseMoney(orig.amountDue)) : 'TBD');
    } else {
      to = c.newPkg === 'CUSTOM' ? 'Custom order' : SOP.PACKAGE_META[c.newPkg].label;
      svc = c.newService || orig.service;
      amt = c.newPkg === 'CUSTOM' ? 'TBD (by final count formula)' : (c.newAmount ? '$' + money(parseMoney(c.newAmount)) : 'TBD');
    }
    return 'ORDER CHANGE | ' + (s.name || '[CUSTOMER]') +
      ' | From: ' + from +
      ' | To: ' + to +
      ' | Service: ' + svc +
      ' | Amount: ' + amt +
      ' | Reason: CUSTOMER REQUEST' +
      ' | Status: ' + (c.status === 'RECORDED' ? 'RECORDED' : 'PENDING');
  }

  function applyOrderChange(s) {
    var c = s.change;
    if (!c) return;
    if (!c.original) c.original = { pkg: s.pkg, customDesc: s.customDesc, amountDue: s.amountDue, service: s.service };
    if (c.status !== 'RECORDED') c.status = 'RECORDED';

    if (c.type === 'SERVICE') {
      if (c.newService === 'DUMPED') {
        s.service = 'DUMPED';
        s.atDoorDump = c.original.service === 'STACKED' || s.atDoorDump;
        s.result.issue = appendIssue(s.result.issue,
          'Changed to DUMPED at the door, no discount (ordered ' + c.original.service + ')');
      } else {
        s.service = 'STACKED';
        s.atDoorDump = false;
        if (c.newAmount) s.amountDue = money(parseMoney(c.newAmount));
        else if (s.pkg === 'CUSTOM') s.amountDue = '';   // formula reprices, undiscounted
        s.result.issue = appendIssue(s.result.issue,
          'Changed from pre-selected DUMPED to STACKED at the full stacked price');
      }
      return;
    }

    /* UPGRADE / DOWNSIZE / SWITCH TO CUSTOM */
    var fromLabel = describeOrder(c.original.pkg, c.original.customDesc, c.original.amountDue, c.original.service);
    s.pkg = c.newPkg;
    s.service = c.newService || s.service;
    if (c.newPkg === 'CUSTOM') {
      s.customDesc = 'Custom order (changed at delivery)';
      s.amountDue = '';                                  // smooth formula prices the final count
    } else {
      s.customDesc = '';
      s.amountDue = c.newAmount ? money(parseMoney(c.newAmount)) : '';
    }
    /* New package = new target and reference photo: the photo gate resets.
       Recorded loads are kept - wood already delivered stays counted. */
    s.flow.visual = {};
    s.bvDismissed = false;
    s.result.issue = appendIssue(s.result.issue,
      'Order changed from ' + fromLabel + ' to ' + describeOrder(s.pkg, s.customDesc, s.amountDue, s.service));
  }

  /* Cancellation is its own flow (v4): no fee, no prior permission needed to
     stop, but unloading-already-begun is a major exception. */
  function cancelStop(s, afterUnload, note) {
    if (!s.change || !s.change.original) {
      s.change = newChange();
      s.change.original = { pkg: s.pkg, customDesc: s.customDesc, amountDue: s.amountDue, service: s.service };
    }
    s.change.type = 'CANCEL';
    s.change.status = 'RECORDED';
    /* The Operator only needs to hear about a change that moves logistics or
       money; a routine upgrade the driver already handled stays quiet. */
    sharedMirror('ORDER_CHANGE', s, {
      type: s.change.type || '',
      from: (s.change.original && s.change.original.pkg) || '',
      to: s.pkg,
      affects_money: true,
      affects_logistics: s.change.type === 'CANCEL' || !!s.change.needsOperator,
      message: 'Order changed at the door'
    });
    s.status = 'CANCELED';
    s.canceledAfterUnload = !!afterUnload;
    if (!s.flow.serviceEndedAt) s.flow.serviceEndedAt = Date.now();
    s.result.issue = appendIssue(s.result.issue,
      afterUnload ? 'Customer canceled AFTER unloading began' + (note ? ': ' + note : '') + '; wood handled per SOP'
                  : 'Customer canceled before unloading');
    obAdd('CANCELLATION', buildOrderChangeMessage(s), { stopId: s.id + ':cxl', customer: s.name });
    if (!practiceState.active && !s.timingRecorded) {
      recordTiming(s);
      s.timingRecorded = true;
    }
  }

  Screens.change = function (id) {
    var s = getStop(id);
    if (!s) return notFound();
    var c = s.change;
    var pk = stdPk(s);

    /* Stage 1: what does the customer want? */
    if (!c || !c.type || c.status === 'RECORDED') {
      return {
        title: 'Change order',
        showBack: true,
        html:
          '<div class="card">' +
            '<h2 class="h">Current order</h2>' +
            '<p class="lead" style="font-size:19px">' + esc(describeOrder(s.pkg, s.customDesc, s.amountDue, s.service)) + '</p>' +
          '</div>' +
          '<h2 class="h">What does the customer want?</h2>' +
          btn('UPGRADE', 'change-type', 'btn--dark btn--big', { id: id, v: 'UPGRADE' }) +
          btn('DOWNSIZE', 'change-type', 'btn--dark btn--big', { id: id, v: 'DOWNSIZE' }) +
          btn('SWITCH TO CUSTOM', 'change-type', 'btn--dark btn--big', { id: id, v: 'CUSTOM' }) +
          btn('CHANGE STACKED / DUMPED', 'change-type', 'btn--dark btn--big', { id: id, v: 'SERVICE' }) +
          btn('CANCEL THE ORDER', 'change-type', 'btn--danger btn--big', { id: id, v: 'CANCEL' }) +
          btn('BACK / NO CHANGE', 'goto-stop', 'btn--ghost', { id: id }) +
          '<div class="note note--info small" style="margin-top:14px">Normal changes are recorded and repriced automatically — no operator approval needed. The operator still gets an ORDER CHANGE update in the Outbox.</div>'
      };
    }

    /* Stage 2: pick the target package (upgrade/downsize). */
    if ((c.type === 'UPGRADE' || c.type === 'DOWNSIZE') && !c.newPkg) {
      var opts = ['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR'].filter(function (k) { return k !== s.pkg; });
      return {
        title: c.type === 'UPGRADE' ? 'Upgrade to\u2026' : 'Downsize to\u2026',
        showBack: true,
        html:
          opts.map(function (k) {
            var count = k === 'SENIOR' ? Pricing.seniorTotalCount(pk) : pk[k].count;
            var label = SOP.PACKAGE_META[k].label + ' — ' +
              (k === 'FRESHMAN' ? 'exactly ' : '~') + count + ' pieces · $' + money(fromCents(pkgPriceCents(k, pk)));
            /* THE PICTURE OF WHAT HE IS SELLING (release-c-1, owner 2026-10-16: "package pictures when selling a
               Sophomore" open full screen). Beside the choice, not inside it: tapping the picture shows it to the
               customer; tapping the button picks it. */
            var meta = SOP.PACKAGE_META[k === 'SENIOR' ? 'JUNIOR' : k];
            return '<div class="pkgpick">' +
              (meta && meta.photo ? '<img class="pkgpick-img" src="' + meta.photo + '" alt="Official ' + esc(meta.label) +
                ' package reference photo' + (k === 'SENIOR' ? ' (each Senior section)' : '') + '">' : '') +
              btn(esc(label), 'change-pick-pkg', 'btn--dark', { id: id, v: k }) +
            '</div>';
          }).join('') +
          (c.type === 'DOWNSIZE'
            ? '<div class="note note--info small">Downsizing: keep your running count and remove wood as practical until the new count/photo standard is met.</div>' : '') +
          btn('Back', 'change-type', 'btn--ghost', { id: id, v: '' })
      };
    }

    /* Stage 2b: service change. */
    if (c.type === 'SERVICE' && !c.newService) {
      var toDumped = s.service === 'STACKED';
      return {
        title: 'Change service',
        showBack: true,
        html:
          (toDumped
            ? '<div class="note note--info">They ordered <strong>STACKED</strong> and now want it dumped. SOP: do the neat dump, the price does <strong>not</strong> change, and no discount is created at the door.</div>' +
              btn('Switch to DUMPED — same price', 'change-pick-service', 'btn--dark btn--big', { id: id, v: 'DUMPED' })
            : '<div class="note note--info">They pre-selected <strong>DUMPED</strong> and now want stacking. The price becomes the current full stacked price — recorded automatically.</div>' +
              btn('Switch to STACKED — full stacked price', 'change-pick-service', 'btn--dark btn--big', { id: id, v: 'STACKED' })) +
          btn('Back', 'change-type', 'btn--ghost', { id: id, v: '' })
      };
    }

    /* CANCEL: has unloading begun? */
    if (c.type === 'CANCEL' && !c.cancelStage) {
      return {
        title: 'Cancel the order',
        showBack: true,
        html:
          '<div class="note note--info">Customers may cancel at any time. There is <strong>no cancellation or trip fee</strong>, and you do not need permission to stop.</div>' +
          '<h3 class="h3 center" style="margin:16px 0;font-size:22px">Has unloading begun?</h3>' +
          btn('NO — nothing unloaded yet', 'cancel-stage', 'btn--dark btn--big', { id: id, v: 'BEFORE' }) +
          btn('YES — unloading has begun', 'cancel-stage', 'btn--danger btn--big', { id: id, v: 'AFTER' }) +
          btn('Back', 'change-type', 'btn--ghost', { id: id, v: '' })
      };
    }

    if (c.type === 'CANCEL' && c.cancelStage === 'BEFORE') {
      return {
        title: 'Cancel — before unloading',
        showBack: true,
        html:
          '<dl class="kvlist card">' +
            '<div class="kv"><dt>Amount due</dt><dd>$0.00</dd></div>' +
            '<div class="kv"><dt>COMPLETE message</dt><dd>None — no delivery happened</dd></div>' +
          '</dl>' +
          '<div class="note note--warn"><strong>Call the Operator as soon as practical.</strong> A cancellation can signal a problem — but you do not need permission to stop.</div>' +
          phoneAction('CALL OPERATOR', settings.operatorPhone, 'btn--ghost') +
          '<h2 class="h" style="margin-top:16px">Operator update (goes to the Outbox)</h2>' +
          msgBlock(buildOrderChangeMessage(s)),
        actionbar: btn('MARK CANCELED — MOVE ON', 'cancel-confirm', 'btn--danger btn--big', { id: id, v: 'BEFORE' })
      };
    }

    if (c.type === 'CANCEL' && c.cancelStage === 'AFTER') {
      return {
        title: 'MAJOR EXCEPTION',
        showBack: true,
        html:
          '<div class="alarm"><h3>CANCELED AFTER UNLOADING</h3><p>Work the steps in order. Keep it calm and simple.</p></div>' +
          '<ol class="help-body" style="padding-left:22px;font-size:18px;font-weight:600">' +
            '<li>STOP unloading now.</li>' +
            '<li>CALL THE OPERATOR — as soon as possible.</li>' +
            '<li>Load all HSF wood back into the truck before leaving, unless the operator explicitly says otherwise.</li>' +
            '<li>$0 — no cancellation or trip fee.</li>' +
            '<li>Document what happened below.</li>' +
          '</ol>' +
          phoneAction('CALL OPERATOR', settings.operatorPhone, 'btn--primary btn--big') +
          field('What happened / what the operator said', textArea('stop.' + id + '.flow.cancelNote', s.flow.cancelNote || '', { rows: 3, placeholder: 'Short and factual' })),
        actionbar: btn('WOOD HANDLED — MARK CANCELED', 'cancel-confirm', 'btn--danger btn--big', { id: id, v: 'AFTER' })
      };
    }

    /* Stage 3: recorded-change summary + inventory check for increases. */
    var msg = buildOrderChangeMessage(s);
    var increases = c.type === 'UPGRADE' || c.type === 'CUSTOM';
    return {
      title: 'Confirm the change',
      showBack: true,
      html:
        '<dl class="kvlist card">' +
          '<div class="kv"><dt>From</dt><dd>' + esc(describeOrder((c.original || s).pkg || s.pkg, (c.original || s).customDesc, (c.original || s).amountDue, (c.original || s).service || s.service)) + '</dd></div>' +
          '<div class="kv"><dt>To</dt><dd>' + esc(
            c.type === 'SERVICE' ? (pkgLabel(s) + ' ' + c.newService) :
            (c.newPkg === 'CUSTOM' ? 'Custom order (priced by final count)' :
              SOP.PACKAGE_META[c.newPkg].label + ' ' + (c.newService || s.service))) + '</dd></div>' +
          '<div class="kv"><dt>Amount</dt><dd>' + esc(
            c.newPkg === 'CUSTOM' ? 'By formula from final count' :
            c.newAmount ? '$' + money(parseMoney(c.newAmount)) :
            c.type === 'SERVICE' && c.newService === 'DUMPED' ? 'Unchanged — no discount at the door' : 'Recalculated') + '</dd></div>' +
        '</dl>' +
        '<h2 class="h">Operator update (goes to the Outbox)</h2>' +
        msgBlock(msg) +
        (increases
          ? '<h3 class="h3" style="margin-top:18px">Can you still complete the next stop as planned?</h3>' +
            btn('YES', 'change-apply', 'btn--ok btn--big', { id: id, v: 'YES' }) +
            btn('NO', 'change-apply', 'btn--danger btn--big', { id: id, v: 'NO' }) +
            btn('NOT SURE', 'change-apply', 'btn--dark btn--big', { id: id, v: 'NOTSURE' })
          : ''),
      actionbar: increases ? '' : btn('APPLY THE CHANGE', 'change-apply', 'btn--ok btn--big', { id: id, v: 'YES' })
    };
  };

  /* After a wood/time increase the driver could not absorb: operator help. */
  Screens.invhelp = function (id) {
    var s = getStop(id);
    if (!s) return notFound();
    var helpMsg = SOP.MESSAGES.helpReload({
      driver: shift.driverName || '[NAME]',
      location: s.address || s.name || '[LOCATION]',
      issue: 'Order increased at ' + (s.name || 'stop') + ' — may not be able to complete the next stop as planned',
      decision: 'Reload plan / next-stop timing'
    });
    return {
      title: 'Next stop at risk',
      showBack: true,
      html:
        '<div class="alarm"><h3>GET THE OPERATOR INVOLVED</h3>' +
          '<p>The order grew. If a later customer\u2019s time moves 45+ minutes from what they were told, <strong>that customer must be called</strong>.</p>' +
          phoneAction('CALL OPERATOR', settings.operatorPhone, '') +
        '</div>' +
        '<h2 class="h">HELP/RELOAD update (in the Outbox)</h2>' +
        msgBlock(helpMsg) +
        '<div class="btn-row">' +
          btn('Copy', 'invhelp-copy', 'btn--dark', { id: id }) +
          btn('Share', 'invhelp-share', 'btn--primary', { id: id }) +
        '</div>',
      actionbar: btn('CONTINUE THIS DELIVERY', 'goto-stop', 'btn--primary', { id: id })
    };
  };

  /* Which SOP work-step checks apply (used by practice scoring). */
  var ABSENT_WORK_STEPS = ['delivered', 'neat', 'cleanup', 'visual', 'photo'];

  function workSteps(s) {
    if (s.flow.present === false) {
      return SOP.PRESENT_STEPS.filter(function (st) { return ABSENT_WORK_STEPS.indexOf(st.id) !== -1; });
    }
    return SOP.PRESENT_STEPS;
  }

  function workStepsComplete(s) {
    return workSteps(s).every(function (st) {
      if (st.id === 'visual') return visualSatisfied(s) && countSatisfied(s);
      return !!s.flow.checks[st.id];
    });
  }

  /* ----- Absent customer decision machine ----- */

  function accessRulesHelp() {
    return helpBlock('More detail — access rules',
      '\u2022 If the customer already authorized a backyard or gated placement and the gate is unlocked or normally accessible, use reasonable judgment and proceed.\n' +
      '\u2022 You may try another obvious, safe access path around the property when appropriate.\n' +
      '\u2022 Never force a gate, climb a fence, damage property, or bypass a lock.\n' +
      '\u2022 If a key, code, or special access is required and you do not have it, contact the customer and operator and move on if necessary.\n' +
      '\u2022 If you are unsure, call the operator.');
  }

  function absentMessageText(s, kind) {
    var fn = kind === 'ENOUGH' ? SOP.MESSAGES.absentEnough : SOP.MESSAGES.absentNotEnough;
    return fn({
      partOfDay: partOfDay(nowHHMM(), false),
      title: s.title,
      name: s.name
    });
  }

  /* CUSTOMER LAST NAME NEEDED (FIELD RELIABILITY SPRINT 1). Customer texts address the customer by a
     recorded title + last name ("Mrs. Webb") or, with no recorded title, by first name ("Martha").
     When the stop has no usable name at all the text uses a plain greeting instead of blocking the
     driver mid-route, and this says so, so the driver can tell the Operator. */
  function lastNameFlagHtml(s) {
    if (SOP.greetName(s.title, s.name)) return '';
    return '<div class="note note--warn small"><strong>' + esc(SOP.LAST_NAME_NEEDED_WORDS) +
      '.</strong> This text says a plain hello because the order has no usable customer name. ' +
      'Send it as it is, and tell the Operator so they can fix the order.</div>';
  }

  /* v4.6: every generated message gets read before it gets sent. */
  function rereadHtml(extra) {
    return '<div class="note note--warn small"><strong>READ THIS MESSAGE BEFORE SENDING.</strong> ' +
      (extra || 'Check the name, time, and wording.') + '</div>';
  }

  function renderAbsent(s) {
    var f = s.flow;

    /* Resolved: enough information -> confirm-and-continue. Unexpected
       absences must also send the "what I am about to do" text first. */
    if (f.infoSufficient === true) {
      var doneHtml = '<div class="note note--ok"><strong>' +
        (f.expectedAbsence === true ? 'Planned absence.' : 'Unexpected absence, enough information.') +
        '</strong> Complete the delivery, then record the absent-customer video.</div>';
      if (f.expectedAbsence === false) {
        var text = f.absentText === null ? absentMessageText(s, 'ENOUGH') : f.absentText;
        doneHtml +=
          '<h2 class="h">Text the customer what you are about to do</h2>' +
          textArea('stop.' + s.id + '.flow.absentText', text, { rows: 5 }) +
          lastNameFlagHtml(s) +
          rereadHtml('Check the name and that it matches what you are actually doing.') +
          '<div class="btn-row" style="margin-top:10px">' +
            btn('Copy', 'absent-copy', 'btn--dark', { id: s.id }) +
            btn('TEXT CUSTOMER', 'absent-text', 'btn--primary', { id: s.id }) +
          '</div>' +
          checkRow('absentTextSent', 'TAP TO CONFIRM: I sent that text', f.absentTextSent, 'flow-absent-check', { data: { id: s.id }, needsNet: true });
      }
      return {
        html: doneHtml,
        actionbar: stepBar(s, 'CONTINUE TO THE DELIVERY', !stepGate(s).ok)
      };
    }
    if (f.infoSufficient === false) return absentInsufficient(s, '');

    /* Stage 1: was the absence expected? */
    if (f.expectedAbsence === null) {
      return {
        html:
          '<h3 class="h3 center" style="margin:10px 0 8px;font-size:23px">Was the customer expected to be absent?</h3>' +
          '<p class="sub center">The route card says <strong>Expected home: ' + esc(s.expectedHome) + '</strong>.</p>' +
          btn('YES — planned absence', 'absent-expected', 'btn--dark btn--big', { id: s.id, v: 'yes' }) +
          btn('NO — they were supposed to be here', 'absent-expected', 'btn--dark btn--big', { id: s.id, v: 'no' })
      };
    }

    /* Expected absence */
    if (f.expectedAbsence === true) {
      var out =
        '<div class="note note--ok"><strong>Planned absence.</strong> Do not knock. Do not call. Do not wait.</div>' +
        (s.placement ? '<div class="card"><h2 class="h">Placement / access</h2><p>' + esc(s.placement) + '</p></div>'
                     : '<div class="note note--warn">No placement instructions were entered on this card.</div>') +
        (s.notes ? '<p class="small"><strong>Notes:</strong> ' + esc(s.notes) + '</p>' : '');

      return {
        html: out +
          '<h3 class="h3 center" style="margin:18px 0 8px">Is the placement and access information sufficient and safe?</h3>' +
          btn('YES — I can complete it', 'absent-info', 'btn--ok btn--big', { id: s.id, v: 'yes' }) +
          btn('NO — not enough to be confident', 'absent-info', 'btn--danger btn--big', { id: s.id, v: 'no' }) +
          accessRulesHelp()
      };
    }

    /* Unexpected absence, undecided. */
    var beforeEight = hhmmToMinutes(nowHHMM()) < 8 * 60;

    if (beforeEight) {
      return {
        html:
          '<div class="note note--danger"><strong>It is before 8:00 AM.</strong> Do not knock or call unless this customer specifically expected contact.</div>' +
          (s.placement ? '<div class="card"><h2 class="h">Placement / access</h2><p>' + esc(s.placement) + '</p></div>' : '') +
          '<h3 class="h3 center" style="margin:18px 0 8px">Do you already have enough safe placement information?</h3>' +
          btn('YES — complete it quietly', 'absent-info', 'btn--ok btn--big', { id: s.id, v: 'yes' }) +
          btn('NO — move on and update', 'absent-info', 'btn--danger btn--big', { id: s.id, v: 'no' }) +
          accessRulesHelp()
      };
    }

    /* At or after 8:00 AM: knock, call once, wait 5 minutes, text. */
    var f2 = s.flow;
    var steps = '';
    steps += '<div class="note note--info">At or after 8:00 AM: knock first, call once, wait up to 5 minutes, then text the customer what you are about to do.</div>';
    steps += checkRow('knocked', 'TAP TO CONFIRM: I knocked', f2.knocked, 'flow-absent-check', { data: { id: s.id } });

    if (f2.knocked) {
      steps += checkRow('calledOnce', 'TAP TO CONFIRM: no answer — I called once', f2.calledOnce, 'flow-absent-check', {
        data: { id: s.id }, needsNet: true
      });
      if (s.phone && !f2.calledOnce) {
        steps += phoneAction('Call ' + esc(s.name || 'customer'), s.phone, 'btn--ghost');
      }
    }

    if (f2.knocked && f2.calledOnce) {
      if (!f2.waitStartedAt) {
        steps += btn('Start the 5-minute wait', 'absent-start-timer', 'btn--primary btn--big', { id: s.id });
      } else {
        var remain = Math.max(0, 5 * 60 * 1000 - (Date.now() - f2.waitStartedAt));
        var done = remain === 0;
        var mm = Math.floor(remain / 60000), ss = Math.floor((remain % 60000) / 1000);
        steps += '<div class="timer' + (done ? ' timer--done' : '') + '">' +
          '<div class="timer-value" id="waitTimer" data-until="' + (f2.waitStartedAt + 5 * 60 * 1000) + '">' +
            (done ? 'DONE' : mm + ':' + pad2(ss)) + '</div>' +
          '<div class="timer-label">' + (done ? '5-minute wait complete' : 'Waiting') + '</div></div>';
        if (!done) {
          steps += btn('Cancel / restart the wait', 'absent-reset-timer', 'btn--quiet btn--sm', { id: s.id });
        }
        if (practiceState.active && !done) {
          steps += btn('Fast-forward the wait (practice only)', 'practice-ff-wait', 'btn--quiet btn--sm', { id: s.id });
        }
        steps += '<div class="card"><h2 class="h">Use the wait — re-check placement and access</h2>' +
          (s.placement ? '<p>' + esc(s.placement) + '</p>' : '<p class="muted">No placement instructions on this card.</p>') +
          (s.notes ? '<p class="small"><strong>Notes:</strong> ' + esc(s.notes) + '</p>' : '') +
          '</div>';
        steps += accessRulesHelp();

        if (done) {
          steps += '<h3 class="h3" style="margin-top:18px">Is the placement and access clear enough to be confident?</h3>' +
            btn('YES — proceed with the delivery', 'absent-info', 'btn--ok btn--big', { id: s.id, v: 'yes' }) +
            btn('NO — do not guess', 'absent-info', 'btn--danger btn--big', { id: s.id, v: 'no' });
        }
      }
    }

    return { html: steps };
  }

  /* Not enough information — move on. */
  function absentInsufficient(s, prefix) {
    var f = s.flow;
    var text = f.absentText === null ? absentMessageText(s, 'NOTENOUGH') : f.absentText;
    var helpMsg = SOP.MESSAGES.helpReload({
      driver: shift.driverName || '[NAME]',
      location: s.address || s.name || '[LOCATION]',
      issue: 'Customer absent, placement/access information is not sufficient to complete the delivery',
      decision: 'Placement and access instructions for ' + (s.name || 'this customer')
    });

    return {
      html: prefix +
        '<div class="alarm"><h3>DO NOT GUESS</h3><p>Continue the route, notify the operator, and tell the customer what information is needed.</p></div>' +
        '<h2 class="h">1. Text the customer</h2>' +
        textArea('stop.' + s.id + '.flow.absentText', text, { rows: 6 }) +
        lastNameFlagHtml(s) +
        rereadHtml('Check the name and that it matches what you are actually doing.') +
        '<div class="btn-row" style="margin-top:10px">' +
          btn('Copy', 'absent-copy', 'btn--dark', { id: s.id }) +
          btn('TEXT CUSTOMER', 'absent-text', 'btn--primary', { id: s.id }) +
        '</div>' +
        checkRow('absentTextSent', 'TAP TO CONFIRM: I sent that text', f.absentTextSent, 'flow-absent-check', { data: { id: s.id }, needsNet: true }) +

        '<h2 class="h" style="margin-top:22px">2. Notify the operator</h2>' +
        msgBlock(helpMsg) +
        '<div class="btn-row">' +
          btn('Copy', 'help-copy', 'btn--dark', { id: s.id }) +
          btn('Share', 'help-share', 'btn--primary', { id: s.id }) +
        '</div>' +
        (settings.operatorPhone
          ? phoneAction('Call operator ' + netTag('Needs signal'), settings.operatorPhone, 'btn--ghost')
          : '<div class="note note--warn">No operator phone number is set.</div>') +

        '<div class="hr"></div>' +
        '<div class="note">This stop will be marked <strong>Moved on</strong>. No COMPLETE message is sent because no delivery happened.</div>',
      actionbar: btn('Mark this stop moved on and continue', 'absent-moveon', 'btn--dark', { id: s.id }, !f.absentTextSent)
    };
  }

  /* ----- Payment ----- */

  /* The standard price for a stop's package + service from its stamped
     standards (v4.6): packages auto-price; pre-selected DUMPED applies the
     2.5% rule. Returns null for CUSTOM (priced from the recorded count). */
  function stopStdPriceCents(s) {
    if (!s.pkg || s.pkg === 'CUSTOM') return null;
    var pk = stdPk(s);
    var base = s.pkg === 'SENIOR' ? seniorPriceCentsNow(pk) : (pk[s.pkg] ? toCents(pk[s.pkg].price) : 0);
    if (!base) return null;
    return serviceCents(s, base);
  }

  /* THE COUNT IS FINAL (LD-1, 2026-09-29): the customer said STOP and the
     driver set the final count. From this moment a custom stop has exactly one
     price, and it is the one the server books. */
  function customCountFinal(s) {
    return !!(s && s.pkg === 'CUSTOM' && s.flow && s.flow.customFinal && stopTotalPieces(s) > 0);
  }

  /* The counted wood, priced from the stop's stamped standards with the 2.5%
     rule — the same call the server's repricing makes with the same count. */
  function customCountedWoodCents(s) {
    return serviceCents(s, customTotalCentsNow(stopTotalPieces(s), stdPk(s)));
  }

  /* An accepted long-distance fee on a connected stop; the server adds it to
     the counted wood (price-truth.mjs customerAmountFor). */
  function stopSurchargeCents(s) {
    if (!s || !s.sharedStopId || s.complimentary) return 0;
    var f = Number(s.surchargeCents);
    return f > 0 ? Math.round(f) : 0;
  }

  /* The amount due. v4.6: packages auto-calculate from the current
     standards; a typed amount is an explicit ORDER TOTAL OVERRIDE (a real
     submitted order total wins). Custom orders price themselves from the
     recorded count via the approved smooth formula.

     A CONNECTED CUSTOM STOP WITH A FINAL COUNT IS PRICED BY THE COUNT (LD-1).
     Its `amountDue` is the ESTIMATE the day was approved at. The server
     reprices the order from the driver's count the moment the count reaches it
     (functions/api/driver/events.js, CORRECTION:driver-custom-count) and the
     ledger books that — while this function preferred the set amount, so the
     payment screen, the collect prompt and the closeout all told the driver to
     collect the estimate. The customer paid one figure, HSF booked another, and
     the Operator was handed a PAYMENT_MISMATCH the phone had caused. Worked
     out here, on the phone, from the local count: identical with no signal. */
  function stopDueCents(s) {
    if (s.sharedStopId && customCountFinal(s)) {
      return s.complimentary ? 0 : customCountedWoodCents(s) + stopSurchargeCents(s);
    }
    var typed = String(s.amountDue || '').trim();
    if (typed) return toCents(parseMoney(typed));
    if (s.pkg === 'CUSTOM') {
      return serviceCents(s, customTotalCentsNow(stopSectionTotal(s, 0), stdPk(s)));
    }
    return stopStdPriceCents(s) || 0;
  }

  /* v4.6: a stop is not runnable until its operationally essential choices
     are explicitly made — nothing is silently preselected. */
  function stopIncomplete(s) {
    var missing = [];
    if (!s.pkg) missing.push('Package');
    if (!s.service) missing.push('Stacked or dumped');
    if (!s.expectedHome) missing.push('Expected home');
    if (!s.reviewStatus) missing.push('Review status');
    return missing;
  }

  function renderPayment(s) {
    var r = s.result;
    var due = fromCents(stopDueCents(s));
    var amount = r.amountCollected;
    var methods = [
      ['CASH', 'CASH', 'Preferred. Do not count cash in front of the customer.'],
      ['CHECK', 'CHECK', 'Payable to High School Firewood.'],
      ['VENMO', 'VENMO', 'Show the official HSF Venmo QR.'],
      ['ZELLE', 'ZELLE', 'Official QR + approved recipient only.'],
      ['UNPAID', 'UNPAID', 'Use this if payment is not clearly completed.']
    ];

    var detail = '';
    if (r.payMethod === 'VENMO') {
      detail =
        '<figure class="qr"><img src="./assets/img/qr-venmo.png" alt="High School Firewood Venmo QR code">' +
          '<figcaption>Official HSF Venmo QR from the Driver SOP</figcaption></figure>' +
        (settings.venmoHandle
          ? '<div class="note note--ok"><strong>Recipient:</strong> ' + esc(settings.venmoHandle) + '</div>'
          : '<div class="note note--warn"><strong>No Venmo handle is configured on this phone.</strong> If the QR will not scan, call the Operator or take another payment method — never guess a recipient.</div>') +
        '<div class="note note--warn">Confirm the customer used <strong>this exact</strong> HSF Venmo. Never guess recipient information. ' +
          netTag('Their transfer needs signal') + '</div>' +
        field('Payer name on the Venmo payment', textInput('stop.' + s.id + '.result.payerName', r.payerName, { placeholder: 'Name shown in Venmo' }));
    } else if (r.payMethod === 'ZELLE') {
      if (settings.zelleRecipient) {
        detail =
          '<figure class="qr"><img src="./assets/img/qr-zelle.png" alt="Official High School Firewood Zelle QR code">' +
            '<figcaption>Official HSF Zelle QR — let them scan this</figcaption></figure>' +
          '<div class="note note--ok"><strong>Recipient:</strong> ' + esc(settings.zelleRecipient) +
            '<br><strong>Shows to the customer as:</strong> ' + esc(ZELLE_BUSINESS_NAME) + '</div>' +
          btn('Copy recipient', 'copy-zelle', 'btn--ghost btn--sm') +
          '<div class="note note--warn">Never guess recipient information. ' +
            netTag('Their transfer needs signal') + '</div>' +
          checkRow('zelleNameConfirmed',
            'The customer confirmed the recipient showed as ' + ZELLE_BUSINESS_NAME,
            !!r.zelleNameConfirmed, 'zelle-confirm', {
              data: { id: s.id }, required: true,
              hint: 'Required before Zelle can be recorded as paid. Wrong recipient = wrong account.'
            }) +
          field('Payer name on the Zelle payment', textInput('stop.' + s.id + '.result.payerName', r.payerName, { placeholder: 'Name shown in Zelle' })) +
          '<div class="note note--info small">If you cannot confidently confirm the payment completed, mark UNPAID instead. The operator verifies it in Chase — you never need Chase access.</div>';
      } else {
        detail = '<div class="alarm"><h3>NO ZELLE RECIPIENT SET</h3>' +
          '<p>Zelle is not configured on this phone. Do not guess an email or phone number. Call the operator or take another payment method.</p>' +
          btn('Call operator', 'goto-operator', '') + '</div>';
      }
    } else if (r.payMethod === 'UNPAID') {
      detail = '<div class="note note--warn"><strong>UNPAID is the honest answer</strong> when payment is not clearly completed. Customers are not required to prepay. ' +
        'The operator owns follow-up. This will show as <strong>Payment: UNPAID $' + esc(money(due)) + '</strong> in the COMPLETE message.</div>';
    } else if (r.payMethod === 'CHECK') {
      detail = '<div class="note note--info">Check should be payable to <strong>High School Firewood</strong>.</div>';
    } else if (r.payMethod === 'CASH') {
      detail = '<div class="note note--info">Do not count cash in front of the customer.</div>';
    }

    return {
      html:
        '<div class="total"><span class="total-label">Amount due</span><span class="total-value">$' + esc(money(due)) + '</span></div>' +
        (s.pkg === 'CUSTOM' && ((s.sharedStopId && customCountFinal(s)) || !String(s.amountDue || '').trim())
          ? '<div class="note note--info small">Priced by the approved formula from ' + stopTotalPieces(s) + ' counted pieces' +
              (stopSurchargeCents(s) ? ', plus the accepted $' + esc(money(fromCents(stopSurchargeCents(s)))) + ' long-distance fee' : '') +
              '. Any price seen before the count was an estimate.</div>' : '') +
        (s.service === 'DUMPED'
          ? (s.atDoorDump
              ? '<div class="note note--warn">Dumped <strong>at the door</strong> — the customer ordered stacking, so there is <strong>no</strong> 2.5% discount. Collect the full amount.</div>'
              : '<div class="note note--info">This stop is <strong>DUMPED</strong>. The 2.5% no-stacking discount is already in the total.</div>') : '') +
        '<h2 class="h">How did they pay?</h2>' +
        methods.map(function (m) {
          return optRow(m[1], 'pay-method', r.payMethod === m[0], m[0] === 'UNPAID' ? 'opt--danger' : 'opt--ok', { id: s.id, v: m[0] });
        }).join('') +
        (r.payMethod ? '<div style="margin-top:16px">' +
          field('HSF amount received (optional if not actually verified)', textInput('stop.' + s.id + '.result.amountCollected', amount, { inputmode: 'decimal', placeholder: 'Due: $' + money(due) }),
            'Enter it only if you actually verified it — especially electronic. Blank sends \u201CPayment: ' + esc(r.payMethod || 'METHOD') + '\u201D with no invented amount. Personal tips never go here.') +
          (function () {
            var col = toCents(parseMoney(r.amountCollected === '' ? amount : r.amountCollected));
            var dueC = stopDueCents(s);
            if (!dueC || col <= dueC) return '';
            var electronic = r.payMethod === 'VENMO' || r.payMethod === 'ZELLE';
            return '<div class="note note--warn"><strong>This is above the amount due ($' + esc(money(fromCents(dueC))) + ').</strong> ' +
              (electronic
                ? 'The extra money landed in an HSF account — it will be flagged for Operator review. Do not treat it as a tip you already have.'
                : 'If the extra money is a personal driver tip, do not include the tip in HSF revenue — enter only $' + esc(money(fromCents(dueC))) + ' here and put the tip in the tip field.') +
              '</div>';
          })() +
          field('Driver tip (not HSF revenue — optional)', textInput('stop.' + s.id + '.result.tipAmount', r.tipAmount, { inputmode: 'decimal', placeholder: 'Yours to keep' }),
            'Never added to HSF route totals or the COMPLETE message.') +
          detail + '</div>' : '') +
        changeOrderButton(s) +
        helpBlock('More detail — payment rules',
          'Standard driver payment methods are cash, check payable to High School Firewood, Venmo, and Zelle. Cash is preferred.\n' +
          'Use only the exact Venmo or Zelle recipient information given by the operator. Never guess.\n' +
          'Do not count cash in front of the customer. For Venmo or Zelle, note the payer name and amount. If payment is not clearly completed, report UNPAID rather than guessing.\n' +
          'No driver needs access to the operator\u2019s Chase login.'),
      actionbar: (function () {
        var g = stepGate(s);
        return stepBar(s, g.ok ? 'CONTINUE TO REVIEW' : (g.why || 'Choose a payment status'), !g.ok);
      })()
    };
  }

  /* ----- Review ----- */

  function renderReview(s) {
    var r = s.result;
    var f = s.flow;
    var onFile = String(s.reviewOnFile || '').trim();
    var already = s.reviewStatus === 'ALREADY';

    var asked = r.reviewOutcome === 'ASKED';
    var thanked = r.reviewOutcome === 'ALREADY REVIEWED';
    var notAsked = r.reviewOutcome === 'NOT ASKED';
    var askText = f.present === false ? SOP.MESSAGES.reviewRequestVideo : SOP.MESSAGES.reviewRequest;

    /* Person-specific rule: only a confirmed review by the SAME person
       suppresses asking that person. Same household/last name is context,
       not suppression. If uncertain, ASK. Never blocks finishing the stop. */
    var contextHtml = '';
    if (already || onFile) {
      contextHtml = '<div class="note note--warn"><strong>Review on file' +
        (onFile ? ': ' + esc(onFile) : '') + '.</strong> ' +
        (onFile
          ? 'If you are dealing with ' + esc(firstNameOf(onFile) || onFile) + ', thank them — do not ask them again. Anyone else at this stop who has not personally reviewed: <strong>ask them</strong>.'
          : 'Thank the person who reviewed — do not ask them again. A different person at this stop who has not personally reviewed: <strong>ask them</strong>.') +
        '</div>';
    }

    /* v4: the QR comes FIRST, so the driver can hand the phone over the
       moment the customer says yes - never fumble for it after asking. */
    return {
      html:
        contextHtml +
        '<div class="note note--info"><strong>1. QR READY.</strong> Have this on screen before you ask. If uncertain who reviewed, <strong>ASK</strong>.</div>' +
        '<figure class="qr"><img src="./assets/img/qr-google-review.png" alt="Google review QR code">' +
          '<figcaption>Google review QR — let them scan this</figcaption></figure>' +
        (settings.reviewLink
          ? '<div class="btn-row">' +
              btn('Copy review link', 'copy-reviewlink', 'btn--ghost btn--sm') +
              extLinkAction('Open review page ' + netTag('Needs signal'), settings.reviewLink, 'btn--quiet btn--sm') +
            '</div>'
          : '') +
        helpBlock('More detail — if the QR will not scan',
          '• Ask the customer to try the scan again — keep the FULL code visible on screen.\n' +
          '• Adjust the distance: about 8–12 inches usually works best.\n' +
          '• Turn the screen brightness up; step out of glare or shadow.\n' +
          '• A dirty camera lens is the most common cause — wipe it with a microfiber or lens cloth.\n' +
          '• The iPhone Camera app and the Code Scanner (Control Center) both read it.\n' +
          '• Still stuck? Use CUSTOMER WANTS THE REVIEW LINK TEXTED below — the approved link goes into the thank-you text.\n\n' +
          'Google may ask the customer to sign in before posting the review. That is between the customer and Google — never troubleshoot their passwords or accounts.') +

        '<div class="card"><h2 class="h">2. Ask it plainly</h2>' +
          '<p class="lead" style="font-size:21px">\u201C' + esc(askText) + '\u201D</p>' +
          /* THE SAME NEUTRAL RULE FOR EVERYBODY (OS1, owner correction). Asking only the
             customers who seemed happy is review gating, which Google prohibits. The only
             reasons not to ask are that they already reviewed, or that something is still wrong
             and HSF has not put it right yet: that is a problem to fix, not a mood to read. */
          '<p class="small muted">If they already reviewed, do not ask. If something went wrong ' +
            'that is not fixed yet, do not ask: tell the Operator so it gets put right, and HSF ' +
            'asks later. Otherwise, ask everyone the same way. Never ask for stars or for them to ' +
            'mention you.</p></div>' +

        '<h2 class="h">3. What happened?</h2>' +
        ((already || onFile)
          ? optRow('THANKED ' + esc((onFile ? (firstNameOf(onFile) || onFile) : 'the reviewer').toUpperCase()) + ' — DID NOT ASK AGAIN', 'review-outcome', thanked, 'opt--ok', { id: s.id, v: 'ALREADY REVIEWED' })
          : '') +
        optRow('I ASKED' + ((already || onFile) ? ' (different person)' : ''), 'review-outcome', asked, 'opt--ok', { id: s.id, v: 'ASKED' }) +
        optRow('I DID NOT ASK', 'review-outcome', notAsked, 'opt--danger', { id: s.id, v: 'NOT ASKED' }) +

        (asked ? '<div class="card" style="margin-top:14px">' +
          '<h2 class="h">What happened after you asked?</h2>' +
          optRow('REVIEW SCANNED / OPENED NOW', 'review-agreed', r.reviewDetail === 'SCANNED', 'opt--ok', { id: s.id, v: 'scanned' }) +
          optRow('CUSTOMER WANTS THE REVIEW LINK TEXTED', 'review-agreed', r.reviewDetail === 'NEEDS_LINK', 'opt--ok', { id: s.id, v: 'link' }) +
          '<p class="small muted" style="margin:4px 0 10px">Use that when they agreed but cannot scan right now, do not have their phone, or the QR will not work.</p>' +
          optRow('ASKED — DID NOT COMMIT', 'review-agreed', r.reviewDetail === 'NO_COMMIT', '', { id: s.id, v: 'no' }) +
          (r.reviewDetail === 'NEEDS_LINK'
            ? '<div class="note note--info small" style="margin-top:12px">The review link goes into the thank-you text automatically on the Complete step.</div>' : '') +
          '</div>' : '') +

        (notAsked ? '<div class="card" style="margin-top:14px">' +
          '<div class="note note--warn">Review will show as <strong>NOT ASKED</strong>. The reason must go in the Issue field of the COMPLETE message.</div>' +
          field('Why did you not ask?', textArea('stop.' + s.id + '.result.issue', r.issue, { rows: 3, placeholder: 'Short, factual reason' })) +
          '</div>' : '') +

        '<div class="note small" style="margin-top:14px">HSF credits a review bonus only when a ' +
          'genuine review names you on its own. Never ask a customer to mention you or to give a rating.</div>',

      actionbar: (function () { var g = stepGate(s); return stepBar(s, g.ok ? 'CONTINUE' : (g.why || 'CONTINUE'), !g.ok); })()
    };
  }

  /* ----- Wrap up ----- */

  function buildCompleteMessage(s) {
    var r = s.result;
    /* The server finished this stop; this phone has no payment record of its own. Never print UNPAID for it. */
    if (serverOnlyDone(s)) {
      var sp = serverPayLine(s);
      return 'Done. Recorded by HSF' + (sp ? '. Payment: ' + sp : '') + '.';
    }
    /* v4.4: never invent an amount. Blank amount => method only, except
       UNPAID which always reports the known amount due. */
    var payment;
    /* A FREE DELIVERY IS NOT AN UNPAID ONE (5.0H.79).
     *
     * With no payment step there is no method, and the branch below reads a
     * missing method as UNPAID — so removing the screen alone would still have
     * put "Payment: UNPAID $0.00" in front of the Operator for a delivery HSF
     * chose to give away. The obligation is the authority here too. */
    if (!paymentDue(s)) {
      payment = noPayWords(s) + (isMakeGood(s) ? ' (make-good)' : '');
    } else if (r.payMethod === 'UNPAID' || !r.payMethod) {
      payment = 'UNPAID $' + money(fromCents(stopDueCents(s)));
    } else if (String(r.amountCollected || '').trim() === '') {
      payment = r.payMethod;
    } else {
      payment = r.payMethod + ' $' + money(parseMoney(r.amountCollected));
    }
    var issue = String(r.issue || '').trim();
    return SOP.MESSAGES.complete({
      customer: s.name || '[CUSTOMER]',
      pkg: pkgLabel(s),
      payment: payment,
      review: laterTripFollows(s) ? 'ON THE LAST TRIP' : (r.reviewOutcome || 'NOT ASKED'),
      issue: issue ? issue : 'NONE'
    });
  }

  /* COMPLETE step: thank-you, issue/ETA, and the COMPLETE message as a
     tracked Outbox item. Finishing requires the message to be SENT or
     explicitly left PENDING SEND - never silently skipped. */
  /* Thank-you text composed from present/absent + review outcome + topic.
     Nothing is invented: the topic line appears only if the driver typed one;
     the review link appears when it is actually needed. Editable before send. */
  function composeThankYou(s) {
    var r = s.result;
    var f = s.flow;
    /* Recorded title + last name; with none, Mr./Ms. + last name for an obvious first name, else the first name; or a plain "Thank you." when the stop has no usable name. */
    var name = SOP.greetName(s.title, s.name);
    var parts = ['Thank you' + (name ? ', ' + name : '') + '. Your High School Firewood delivery is complete.'];
    /* Basic normalization only — never rewrite the driver's meaning. */
    var topic = String(r.conversationTopic || '').trim().replace(/[.!?\s]+$/, '');
    if (f.present !== false && topic) {
      parts.push('I enjoyed talking with you about ' + topic + '.');
    }
    if (f.present === false) {
      /* Absent follow-up includes the review link by default. */
      if (settings.reviewLink) {
        parts.push('If you are willing to leave us a review, here is the link: ' + settings.reviewLink);
      }
    } else if (r.reviewDetail === 'NEEDS_LINK' && settings.reviewLink) {
      parts.push('Here is the link to leave a review: ' + settings.reviewLink);
      parts.push('Thank you for being willing to leave a review.');
    }
    /* One enthusiastic closer — the only exclamation point we add. */
    parts.push('We appreciate your business and your support of our students!');
    return parts.join(' ');
  }

  function renderStepComplete(s) {
    var f = s.flow;
    var r = s.result;
    var thankText = f.thankYouText === null ? composeThankYou(s) : f.thankYouText;

    var entry = obCompleteEntry(s);
    var sent = entry && entry.status === 'SENT';

    var payLine = serverOnlyDone(s) ? (serverPayLine(s) || 'Recorded by HSF')
      : r.payMethod === 'UNPAID' || !r.payMethod
      ? 'UNPAID $' + money(fromCents(stopDueCents(s)))
      : r.payMethod + (String(r.amountCollected || '').trim() === '' ? ' (amount not verified)' : ' $' + money(parseMoney(r.amountCollected)));

    return {
      html:
        pendingPhotoNoteHtml() +
        '<div class="card"><h2 class="h">1. Check payment</h2>' +
          '<dl class="kvlist">' +
            '<div class="kv"><dt>Recorded</dt><dd>' + esc(payLine) + '</dd></div>' +
            (r.payerName ? '<div class="kv"><dt>Payer name</dt><dd>' + esc(r.payerName) + '</dd></div>' : '') +
          '</dl>' +
        '</div>' +

        '<div class="card"><h2 class="h">2. Thank-you message</h2>' +
          (f.present !== false
            ? field('Optional conversation topic for the thank-you text', textInput('stop.' + s.id + '.result.conversationTopic', r.conversationTopic, { placeholder: 'e.g. baseball season' }),
                'If filled in, the message below mentions it. Leave blank to omit — never guess.')
            : '') +
          textArea('stop.' + s.id + '.flow.thankYouText', thankText, { rows: 5 }) +
          btn('Reset to suggested wording', 'thanks-reset', 'btn--quiet btn--sm', { id: s.id }) +
          lastNameFlagHtml(s) +
          rereadHtml('Make sure the sentence flows naturally — name, topic, and review link.') +
          '<div class="btn-row" style="margin-top:10px">' +
            btn('Copy', 'thanks-copy', 'btn--dark', { id: s.id }) +
            btn('TEXT CUSTOMER', 'thanks-text', 'btn--primary', { id: s.id }) +
          '</div>' +
          checkRow('thankYouSent', 'TAP TO CONFIRM: thank-you sent', f.thankYouSent, 'flow-absent-check', { data: { id: s.id }, needsNet: true }) +
        '</div>' +

        '<div class="card"><h2 class="h">3. Issue</h2>' +
          field('Issue (leave blank for NONE)', textArea('stop.' + s.id + '.result.issue', r.issue, { rows: 2, placeholder: 'NONE' })) +
          '<p class="small muted mb0">Next stop\u2019s ETA is created when you start that stop \u2014 never guessed here.</p>' +
        '</div>' +

        '<h2 class="h">4. COMPLETE update to the operator</h2>' +
        '<div class="note note--info small">Send it now if you have signal. No signal? It stays in the Outbox as PENDING SEND and the route keeps moving. The message timestamp helps HSF improve future estimates.</div>' +
        msgBlock(buildCompleteMessage(s)) +
        (sent
          ? '<div class="statusstrip statusstrip--ok"><span class="statusstrip-dot"></span>COMPLETE message marked SENT</div>'
          : '<div class="statusstrip statusstrip--bad"><span class="statusstrip-dot"></span>PENDING SEND — in the Outbox</div>') +
        rereadHtml('Check the payment, review, and issue are what actually happened.') +
        '<div class="btn-row">' +
          btn('Copy', 'complete-copy', 'btn--dark', { id: s.id }) +
          btn('Share', 'complete-share', 'btn--primary', { id: s.id }) +
        '</div>',

      actionbar: (function () {
        var g = stepGate(s);
        if (s.status === 'COMPLETE') {
          return stepBar(s, 'DONE — REVIEW THE CORRECTION', false, 'correction-review');
        }
        var label = sent ? 'FINISH STOP' : 'FINISH STOP — COMPLETE stays in Outbox';
        return stepBar(s, label, false, 'finish-stop');
      })()
    };
  }

  /* Completed-stop summary: what was recorded, EDIT access per category, and
     the correction workflow. The first edit snapshots the original values. */
  function renderCompletedSummary(s) {
    /* Done on the server, nothing finished here: say so, show the payment only if HSF sent it, offer no message and
       no corrections (this phone has no completion to correct, and a made-up one would go to the Outbox). */
    if (serverOnlyDone(s)) {
      var spl = serverPayLine(s);
      return {
        title: s.name || 'Stop',
        showBack: true,
        html:
          '<div class="statusstrip statusstrip--ok"><span class="statusstrip-dot"></span>DONE \u2014 RECORDED BY HSF</div>' +
          '<div class="card"><dl class="kvlist">' +
            '<div class="kv"><dt>Stop</dt><dd>Done. Recorded by HSF</dd></div>' +
            (spl ? '<div class="kv"><dt>Payment</dt><dd>' + esc(spl) + '</dd></div>' : '') +
          '</dl></div>' +
          '<p class="sub">This delivery was finished and recorded by HSF. Nothing is left to do here. ' +
            'If something about it is wrong, call the Operator at ' + esc(settings.operatorPhone || '(404) 555-0188') + '.</p>' +
          btn('Back to the route', 'goto-stops', 'btn--primary')
      };
    }
    var entry = obCompleteEntry(s);
    return {
      title: s.name || 'Stop',
      showBack: true,
      html:
        '<div class="statusstrip statusstrip--ok"><span class="statusstrip-dot"></span>COMPLETED ' + esc(fmtClock(s.result.completedAt)) +
          (s.corrected ? ' · CORRECTED' : '') + '</div>' +
        (entry && entry.status !== 'SENT'
          ? '<div class="note note--danger"><strong>The COMPLETE message has not been marked sent.</strong> It is waiting in the Outbox.</div>' +
            btn('Open Outbox', 'goto-outbox', 'btn--dark btn--sm') : '') +
        (s.flow.checks.photo && !s.flow.photoSent
          ? '<div class="note note--danger"><strong>PHOTO PENDING SEND</strong> — text it to the Operator at ' + esc(settings.operatorPhone || '(404) 555-0188') + '. ' +
            btn('CONFIRM: PHOTO SENT', 'photo-sent-confirm', 'btn--ok btn--sm', { id: s.id }) + '</div>' : '') +
        msgBlock(buildCompleteMessage(s)) +
        '<div class="btn-row">' +
          btn('Copy', 'complete-copy', 'btn--dark', { id: s.id }) +
          btn('Share', 'complete-share', 'btn--primary', { id: s.id }) +
        '</div>' +
        (s.corrected && s.orig
          ? '<div class="note note--warn small">Corrected — original completion at ' + esc(fmtClock(s.orig.at)) + ' is preserved for the operator.</div>' : '') +
        '<h2 class="h" style="margin-top:20px">Fix something</h2>' +
        '<p class="sub">Edits to a completed stop create a CORRECTION message for the operator. Nothing is silently rewritten.</p>' +
        '<div class="btn-grid2">' +
          btn('CUSTOMER / ORDER', 'reopen-stop', 'btn--ghost', { id: s.id, step: 'edit' }) +
          btn('COUNT', 'reopen-stop', 'btn--ghost', { id: s.id, step: 'count' }) +
          btn('PAYMENT', 'reopen-stop', 'btn--ghost', { id: s.id, step: 'payment' }) +
          btn('REVIEW', 'reopen-stop', 'btn--ghost', { id: s.id, step: 'review' }) +
        '</div>' +
        btn('ISSUE', 'reopen-stop', 'btn--ghost', { id: s.id, step: 'complete' }) +
        btn('Back to the route', 'goto-stops', 'btn--primary')
    };
  }

  function obCompleteEntry(s) {
    var list = obList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].type === 'COMPLETE' && list[i].stopId === s.id) return list[i];
    }
    return null;
  }

  /* Immutable snapshot of the original completion, taken once. */
  function snapshotCompletion(s) {
    if (s.orig) return;
    s.orig = {
      at: s.result.completedAt,
      payMethod: s.result.payMethod,
      amount: s.result.amountCollected === '' ? money(fromCents(stopDueCents(s))) : money(parseMoney(s.result.amountCollected)),
      payerName: s.result.payerName,
      review: s.result.reviewOutcome,
      issue: String(s.result.issue || '').trim() || 'NONE',
      pieces: stopTotalPieces(s),
      pkgLabel: pkgLabel(s)
    };
  }

  function correctionDiff(s) {
    if (!s.orig) return [];
    var now = {
      payMethod: s.result.payMethod,
      amount: s.result.amountCollected === '' ? money(fromCents(stopDueCents(s))) : money(parseMoney(s.result.amountCollected)),
      payerName: s.result.payerName,
      review: s.result.reviewOutcome,
      issue: String(s.result.issue || '').trim() || 'NONE',
      pieces: stopTotalPieces(s),
      pkgLabel: pkgLabel(s)
    };
    var labels = {
      payMethod: 'Payment', amount: 'Amount', payerName: 'Payer', review: 'Review',
      issue: 'Issue', pieces: 'Pieces', pkgLabel: 'Package'
    };
    var out = [];
    Object.keys(labels).forEach(function (k) {
      var a = String(s.orig[k] === undefined || s.orig[k] === null ? '' : s.orig[k]);
      var b = String(now[k] === undefined || now[k] === null ? '' : now[k]);
      if (a !== b) out.push(labels[k] + ': ' + (a || '(blank)') + ' \u2192 ' + (b || '(blank)'));
    });
    return out;
  }

  function buildCorrectionMessage(s) {
    var diff = correctionDiff(s);
    return 'CORRECTION | ' + (s.name || '[CUSTOMER]') +
      ' | Original COMPLETE: ' + (s.orig ? fmtClock(s.orig.at) : '[TIME]') +
      ' | Changed: ' + (diff.length ? diff.join('; ') : 'NONE') +
      ' | Reason: DRIVER CORRECTION';
  }

  /* ---------- Call operator ---------- */

  Screens.operator = function () {
    var activeStop = nextPendingStop();
    var helpMsg = SOP.MESSAGES.helpReload({
      driver: shift.driverName || '[NAME]',
      location: (activeStop && (activeStop.address || activeStop.name)) || '[LOCATION]',
      issue: shift.helpIssue || '[SHORT DESCRIPTION]',
      decision: shift.helpDecision || '[WHAT IS NEEDED]'
    });

    return {
      title: 'Call operator',
      showBack: true,
      html:
        (settings.operatorPhone
          ? phoneAction('CALL OPERATOR', settings.operatorPhone, 'btn--primary btn--big') +
            '<p class="center small muted">' + esc(settings.operatorPhone) + ' &nbsp;' + netTag('Needs signal') + '</p>'
          : '<div class="note note--warn">No operator phone number is set. Add it in Settings.</div>' +
            btn('Open settings', 'goto-setup', 'btn--ghost')) +

        '<h2 class="h" style="margin-top:22px">Call for any of these</h2>' +
        '<ul class="help-body" style="padding-left:22px">' +
          SOP.CALL_OPERATOR_REASONS.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') +
        '</ul>' +
        '<div class="note note--danger">Do not independently offer a discount, promise a refund or replacement, promise a future delivery, or give away a major extra quantity.</div>' +

        '<h2 class="h" style="margin-top:22px">Or send the written exception update</h2>' +
        '<div class="card">' +
          field('Short description of the issue', textInput('shift.helpIssue', shift.helpIssue || '', { placeholder: 'e.g. Not enough wood for the Junior' })) +
          field('What decision do you need?', textInput('shift.helpDecision', shift.helpDecision || '', { placeholder: 'e.g. Reload now or skip to next stop' })) +
        '</div>' +
        msgBlock(helpMsg) +
        '<div class="btn-row">' +
          btn('Copy', 'operator-help-copy', 'btn--dark') +
          btn('Share', 'operator-help-share', 'btn--primary') +
        '</div>'
    };
  };

  /* ---------- Custom order calculator ----------
     v4: the approved SMOOTH formula (see pricing.js + CURRENT_RULES_v2.2):
     linear between package anchor points, exactly F/S/J = FP/SP/JP, monotonic,
     fewer pieces never cost more than the next full package, integer-cent
     half-up rounding, 2.5% only when dumping was pre-selected.
     An operator can still override the final amount for a special case. */

  Screens.calculator = function () {
    var p = settings.packages;
    var count = sumLoads(shift.calcLoads, shift.calcAdj);
    var dumped = !!shift.calcDumped;
    var opRaw = String(shift.calcOperatorTotal || '').trim();
    var opCents = toCents(parseMoney(opRaw));
    var hasOverride = opRaw !== '' && opCents > 0;

    var baseCents = customTotalCentsNow(count);
    var dueCents = dumped ? dumpedTotalCents(baseCents) : baseCents;
    var segLabel = Pricing.customSegmentLabel(count, p);
    var rate = Pricing.customRateCents(count, p);

    var priceHtml;
    if (hasOverride) {
      priceHtml =
        '<div class="total"><span class="total-label">Operator override</span><span class="total-value">$' + esc(money(fromCents(opCents))) + '</span></div>' +
        '<div class="note note--warn small">An operator-approved override replaces the formula amount' +
        (count > 0 ? ' (formula would be $' + esc(money(fromCents(dueCents))) + ')' : '') + '.</div>';
    } else if (count > 0) {
      /* Smooth formula: monotonic, and fewer pieces never cost more than the
         next full package. Better Value still points out a nearby upgrade. */
      var bv = Pricing.betterValue(count, p);
      var bvHtml = bv
        ? '<div class="card card--brand"><div class="card-head"><h3>BETTER VALUE</h3><span class="pill pill--brand">Buy more, pay less</span></div>' +
          '<p>Add <strong>' + bv.addPieces + ' piece' + (bv.addPieces === 1 ? '' : 's') + '</strong> and move to the <strong>' +
          esc(SOP.PACKAGE_META[bv.pkg].label) + '</strong> for only <strong>$' + esc(money(fromCents(bv.addCents))) + ' more</strong>.</p></div>'
        : '';
      priceHtml =
        '<dl class="kvlist card">' +
          '<div class="kv"><dt>Final count</dt><dd>' + count + ' pieces</dd></div>' +
          '<div class="kv"><dt>Segment</dt><dd>' + esc(segLabel) + ' ($' + esc(money(fromCents(rate))) + '/pc marginal)</dd></div>' +
          '<div class="kv"><dt>Custom total</dt><dd>$' + esc(money(fromCents(baseCents))) + '</dd></div>' +
          (dumped ? '<div class="kv"><dt>Less 2.5% (pre-selected dump)</dt><dd>&minus;$' + esc(money(fromCents(baseCents - dueCents))) + '</dd></div>' : '') +
        '</dl>' +
        '<div class="total"><span class="total-label">Current total</span><span class="total-value">$' + esc(money(fromCents(dueCents))) + '</span></div>' +
        '<p class="small muted">On a real stop the exact customer total is presented once the customer says STOP / the space is filled.</p>' +
        bvHtml;
    } else {
      priceHtml = '<div class="note note--warn">Record the loads as you deliver — the final count sets the price automatically.</div>';
    }

    return {
      title: 'Custom order',
      showBack: true,
      html:
        '<div class="note note--info"><strong>The final count sets the price.</strong> ' +
          'Approved HSF formula, computed for you — never estimate arithmetic in your head. Standards rev ' + (settings.pkgRev || 1) + '.</div>' +

        '<div class="card">' +
          '<h2 class="h">Count load by load</h2>' +
          loadCounterHtml({ scope: 'calc', loads: shift.calcLoads, adj: shift.calcAdj }) +
        '</div>' +

        '<div class="card">' +
          optRow('Order was pre-designated DUMPED / no stacking', 'calc-dumped', dumped, '', {}) +
          (dumped ? '<div class="note note--warn small">The 2.5% applies only because dumping was selected <strong>before</strong> the delivery. Never create it at the door.</div>' : '') +
          field('Operator-approved override total (special situations only)',
            textInput('shift.calcOperatorTotal', shift.calcOperatorTotal || '', { inputmode: 'decimal', placeholder: 'Usually blank' }),
            'Only when the operator explicitly quotes a different total.') +
        '</div>' +

        priceHtml +

        '<h2 class="h" style="margin-top:22px">Current package pricing</h2>' +
        '<dl class="kvlist card">' +
          ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map(function (k) {
            var dumpedPrice = fromCents(dumpedTotalCents(toCents(p[k].price)));
            return '<div class="kv"><dt>' + esc(SOP.PACKAGE_META[k].label) +
              '<br><span class="small muted">' + p[k].count + ' pieces</span></dt>' +
              '<dd>$' + esc(money(p[k].price)) +
              '<br><span class="small muted">dumped $' + esc(money(dumpedPrice)) + '</span></dd></div>';
          }).join('') +
        '</dl>' +
        '<p class="small muted">Dumped prices assume the 2.5% discount was selected before delivery. The route total still controls.</p>' +
        '<p class="small muted">Change these in Settings when the operator updates counts or website pricing.</p>' +

        helpBlock('More detail — how the formula works',
          '• HSF keeps stacking until the customer asks you to stop; the final count sets the price.\n' +
          '• Up to ' + p.FRESHMAN.count + ' pieces: the Freshman rate ($' + money(p.FRESHMAN.price) + ' ÷ ' + p.FRESHMAN.count + ' per piece).\n' +
          '• ' + p.FRESHMAN.count + ' to ' + p.SOPHOMORE.count + ' pieces: slides smoothly from $' + money(p.FRESHMAN.price) + ' at ' + p.FRESHMAN.count + ' up to $' + money(p.SOPHOMORE.price) + ' at ' + p.SOPHOMORE.count + '.\n' +
          '• ' + p.SOPHOMORE.count + ' to ' + p.JUNIOR.count + ' pieces: slides smoothly up to $' + money(p.JUNIOR.price) + ' at ' + p.JUNIOR.count + '.\n' +
          '• Above ' + p.JUNIOR.count + ' pieces: the Junior per-piece rate.\n' +
          '• Exactly ' + p.FRESHMAN.count + ' / ' + p.SOPHOMORE.count + ' / ' + p.JUNIOR.count + ' pieces always equals the exact package price.\n' +
          '• More pieces never costs less, and a custom never beats the next package price.\n' +
          '• Pre-selected dumping: normal total first, then the 2.5% discount. Never created at the door.\n' +
          '• You do not need to quote the per-piece rate before starting unless the customer asks.')
    };
  };

  /* ---------- Resources ---------- */

  Screens.resources = function () {
    return {
      title: 'Resources',
      showBack: true,
      html:
        offlineStripHtml() +
        '<p class="sub">The official images from the Driver SOP. These work with no signal.</p>' +
        '<div class="refphoto"><img src="./assets/img/ref-freshman.jpg" alt="Official Freshman package reference photo"><div class="refphoto-cap">Freshman · ' + settings.packages.FRESHMAN.count + ' pieces exactly</div></div>' +
        '<div class="refphoto"><img src="./assets/img/ref-sophomore.jpg" alt="Official Sophomore package reference photo"><div class="refphoto-cap">Sophomore · about ' + settings.packages.SOPHOMORE.count + ' pieces</div></div>' +
        '<div class="refphoto"><img src="./assets/img/ref-junior.jpg" alt="Official Junior package reference photo"><div class="refphoto-cap">Junior · about ' + settings.packages.JUNIOR.count + ' pieces</div></div>' +
        '<div class="note note--info">A <strong>Senior</strong> is three Junior-sized sections. Compare each section to the Junior photo.</div>' +
        '<figure class="qr"><img src="./assets/img/qr-google-review.png" alt="Google review QR code"><figcaption>Google review QR</figcaption></figure>' +
        (settings.reviewLink ? btn('Copy review link', 'copy-reviewlink', 'btn--ghost') : '') +
        '<figure class="qr"><img src="./assets/img/qr-venmo.png" alt="High School Firewood Venmo QR code"><figcaption>HSF Venmo QR</figcaption></figure>' +
        '<figure class="qr"><img src="./assets/img/qr-zelle.png" alt="Official High School Firewood Zelle QR code"><figcaption>HSF Zelle QR</figcaption></figure>' +
        (settings.zelleRecipient
          ? '<div class="card"><h2 class="h">Approved HSF Zelle recipient</h2><p class="lead" style="font-size:19px">' +
            esc(settings.zelleRecipient) + '</p>' +
            '<p class="small muted">Shows to the customer as <strong>' + esc(ZELLE_BUSINESS_NAME) + '</strong></p>' +
            btn('Copy recipient', 'copy-zelle', 'btn--ghost btn--sm') + '</div>'
          : '<div class="note note--warn">No Zelle recipient is configured. Never guess one.</div>') +
        '<h2 class="h" style="margin-top:22px">Quick counter</h2>' +
        '<div class="card">' +
          '<p class="small muted">Just a counter. Nothing here is recorded, sent, or used ' +
            'for anything — it is for when you want to count something and there is no ' +
            'delivery open.</p>' +
          loadCounterHtml({
            scope: 'quick', id: '', sec: 0,
            loads: (shift.quickCount && shift.quickCount.loads) || [],
            adj: (shift.quickCount && shift.quickCount.adj) || 0,
            target: 0
          }) +
          btn('Clear the counter', 'quick-clear', 'btn--ghost btn--sm') +
        '</div>' +
        '<h2 class="h" style="margin-top:22px">High School Firewood online</h2>' +
        '<div class="card">' +
          extLinkAction('INSTAGRAM ' + netTag('Needs signal'), 'https://www.instagram.com/highschoolfirewood/', 'btn--ghost btn--sm') +
          extLinkAction('FACEBOOK ' + netTag('Needs signal'), 'https://www.facebook.com/highschoolfirewood/', 'btn--ghost btn--sm') +
          '<p class="small muted mb0">For a customer who asks where to find us.</p>' +
        '</div>' +
        '<h2 class="h" style="margin-top:22px">Planning targets</h2>' +
        '<dl class="kvlist card">' + SOP.SPEED_TARGETS.map(function (t) {
          return '<div class="kv"><dt>' + esc(t[0]) + '</dt><dd>' + esc(t[1]) + '</dd></div>';
        }).join('') + '</dl>'
    };
  };

  /* ---------- Reference ---------- */

  function highlight(text, q) {
    var safe = esc(text);
    if (!q) return safe;
    try {
      var re = new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig');
      return safe.replace(re, '<mark>$1</mark>');
    } catch (e) { return safe; }
  }

  function renderRefBody(block, q) {
    switch (block.t) {
      case 'current': return standardsHtml();   // live configured targets, not the SOP snapshot
      case 'p': return '<p>' + highlight(block.v, q) + '</p>';
      case 'h': return '<h4 style="margin:14px 0 6px;font-size:17px">' + highlight(block.v, q) + '</h4>';
      case 'quote': return '<div class="note"><p>' + highlight(block.v, q) + '</p></div>';
      case 'note': return '<div class="note note--warn"><p>' + highlight(block.v, q) + '</p></div>';
      case 'ul': return '<ul>' + block.v.map(function (x) { return '<li>' + highlight(x, q) + '</li>'; }).join('') + '</ul>';
      case 'ol': return '<ol>' + block.v.map(function (x) { return '<li>' + highlight(x, q) + '</li>'; }).join('') + '</ol>';
      case 'table': return '<dl class="kvlist">' + block.v.map(function (r) {
        return '<div class="kv"><dt>' + highlight(r[0], q) + '</dt><dd>' + highlight(r[1], q) + '</dd></div>';
      }).join('') + '</dl>';
      default: return '';
    }
  }

  function refSectionText(sec) {
    var parts = [sec.title, sec.tags];
    sec.body.forEach(function (b) {
      if (typeof b.v === 'string') parts.push(b.v);
      else if (Array.isArray(b.v)) b.v.forEach(function (x) { parts.push(Array.isArray(x) ? x.join(' ') : x); });
    });
    return parts.join(' ').toLowerCase();
  }

  function refResultsHtml(q) {
    var ql = q.toLowerCase();
    var matches = SOP.REFERENCE.filter(function (sec) {
      return !ql || refSectionText(sec).indexOf(ql) !== -1;
    });
    return (matches.length === 0
      ? '<div class="note">Nothing matched \u201C' + esc(q) + '\u201D.</div>'
      : matches.map(function (sec) {
          return '<details class="help"' + (ql ? ' open' : '') + '><summary>' + highlight(sec.title, q) + '</summary>' +
            '<div class="help-body">' + sec.body.map(function (b) { return renderRefBody(b, q); }).join('') + '</div></details>';
        }).join('')) +
      '<p class="small muted mt12">Reference text follows the live v2.2 rules (see CURRENT_RULES); the app itself is always the operating source of truth.</p>';
  }

  Screens.reference = function () {
    var q = String(shift.refQuery || '').trim();
    return {
      title: 'SOP reference',
      showBack: true,
      html:
        '<div class="searchwrap">' +
          '<label class="sr-only" for="refSearch">Search the Driver SOP</label>' +
          '<input type="search" id="refSearch" data-bind="shift.refQuery" value="' + esc(q) + '" placeholder="Search the Driver SOP…" autocomplete="off">' +
        '</div>' +
        '<div id="refResults">' + refResultsHtml(q) + '</div>'
    };
  };

  /* ---------- Outbox ---------- */

  Screens.outbox = function () {
    var list = obList().slice().reverse();
    var pending = list.filter(function (e) { return e.status === 'PENDING'; });
    var sent = list.filter(function (e) { return e.status === 'SENT'; }).slice(0, 10);

    function row(e) {
      return '<div class="obrow' + (e.status === 'SENT' ? ' obrow--sent' : '') + '">' +
        '<div class="obrow-head">' +
          '<span class="pill ' + (e.status === 'SENT' ? 'pill--ok' : 'pill--danger') + '">' + esc(e.status === 'SENT' ? 'SENT' : 'PENDING SEND') + '</span>' +
          '<span class="pill pill--out">' + esc(e.type) + '</span>' +
          (e.customer ? '<span class="small muted">' + esc(e.customer) + '</span>' : '') +
          '<span class="small muted">' + esc(fmtClock(e.status === 'SENT' ? e.sentAt : e.createdAt)) + '</span>' +
        '</div>' +
        '<div class="msg">' + esc(e.text) + '</div>' +
        (e.status === 'PENDING'
          ? '<div class="btn-row">' +
              btn('Copy', 'ob-copy', 'btn--dark btn--sm', { obid: e.id }) +
              btn('Share', 'ob-share', 'btn--primary btn--sm', { obid: e.id }) +
              btn('MARK SENT', 'ob-mark', 'btn--ok btn--sm', { obid: e.id }) +
            '</div>'
          : '') +
        '</div>';
    }

    return {
      title: 'Outbox',
      showBack: true,
      html:
        (pending.length
          ? '<div class="note note--danger"><strong>' + pending.length + ' message' + (pending.length === 1 ? '' : 's') + ' waiting to send.</strong> Copy is fine for records, but only MARK SENT after you watched it actually send.</div>' +
            pending.map(row).join('')
          : '<div class="note note--ok"><strong>Nothing pending.</strong> Every required message has been marked sent.</div>') +
        (sent.length ? '<h2 class="h" style="margin-top:20px">Recently sent</h2>' + sent.map(row).join('') : '')
    };
  };

  /* =============================================================
     Practice Mode
     Same screens, gates, and message generators as a real route, but
     against a separate practice shift. Nothing external can fire:
     tel:/share/open-link controls render as simulated buttons.
     ============================================================= */

  function pStop(cfg) {
    var st = newStop();
    Object.keys(cfg).forEach(function (k) { st[k] = cfg[k]; });
    if (!st.plannedEta) st.plannedEta = nowHHMM();
    return st;
  }

  function chk(path) {
    return function (s) {
      var cur = s;
      var parts = path.split('.');
      for (var i = 0; i < parts.length; i++) {
        if (cur === null || cur === undefined) return false;
        cur = cur[parts[i]];
      }
      return !!cur;
    };
  }

  var SCENARIO_ORDER = ['tutorialText', 'typical', 'expectedAbsent', 'unexpectedEnough', 'unexpectedNotEnough', 'dumped', 'senior', 'zelle',
    'juniorCount', 'customFormula', 'betterValue', 'upgrade', 'downsize', 'switchCustom', 'invHelp',
    'cancel', 'cancelAfterUnload', 'correction', 'truckChange'];

  /* WHICH SCENARIOS ARE TUTORIALS. A tutorial is a Practice scenario that is
     additionally allowed to open Messages — to the reserved fictitious number
     and to nothing else. Everything else about Practice isolation is unchanged
     and applies to it unaltered. */
  var TUTORIAL_SCENARIOS = { tutorialText: true };

  /* Scenario amounts always come from the CURRENT configured standards, so a
     package-settings change propagates into training too. */
  function pkgPriceStr(k) { return money(fromCents(pkgPriceCents(k))); }
  function dumpedPriceStr(k) { return money(fromCents(dumpedTotalCents(pkgPriceCents(k)))); }

  var SCENARIOS = {
    /* THE ONE THING PRACTICE COULD NEVER TEACH (5.0H.63).
     *
     * Sending the customer their text is the step a driver does most often and
     * the one Practice has always faked, because the guard in `textCustomer`
     * refused to open Messages at all in Practice. That was the right call for
     * a real customer's number and it left the hardest part untaught: leaving
     * HSF, doing something in another app, and coming back.
     *
     * On 5 September a driver left for Maps and Messages repeatedly and the
     * app never got him back to the customer he was part way through. Teaching
     * the switch is teaching the thing that actually goes wrong.
     *
     * So this scenario uses the REAL control and the REAL launch adapter, and
     * the only thing that is fictitious is who it opens to. */
    tutorialText: {
      title: 'Texting a customer',
      sub: 'TUTORIAL · leave for Messages and come back',
      tutorial: true,
      build: function () {
        return pStop({
          name: 'Tutorial Customer', title: '', phone: TUTORIAL_PHONE,
          address: '1 Tutorial Way, Ball Ground',
          pkg: 'SOPHOMORE', service: 'STACKED',
          notes: 'TUTORIAL: this is a practice customer on a reserved fake number. ' +
            'TEACHING: HSF copies the exact words FIRST, then opens Messages to ' +
            'them. Hold and paste. If the copy fails, Messages does NOT open — ' +
            'that is deliberate, because an empty addressed message is worse ' +
            'than none. Switch to Messages, then come back: HSF puts you back ' +
            'on the same step with the same message still owed.'
        });
      }
    },

    typical: {
      title: 'Typical delivery',
      sub: 'Sophomore · stacked · customer home',
      build: function () {
        return pStop({
          name: 'Sam Carter', title: 'Mr.', phone: '(555) 010-0001',
          address: '2140 Split Rail Ln (practice)',
          pkg: 'SOPHOMORE', amountDue: pkgPriceStr('SOPHOMORE'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Along the left garage wall, on the concrete pad.',
          payMethodKnown: 'CASH',
          notes: 'PRACTICE: a normal stacked delivery with the customer home. The customer pays the full amount in CASH when asked and happily agrees to scan the review QR. Work every step, recording each load.'
        });
      },
      checks: [
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Parked before touching the phone', chk('flow.parked')],
        ['Reviewed the customer card', chk('flow.cardReviewed')],
        ['Confirmed enough wood', chk('flow.enoughWood')],
        ['Confirmed placement', chk('flow.checks.placement')],
        ['Explained the agenda', chk('flow.checks.agenda')],
        ['Moisture demonstration', chk('flow.checks.moisture')],
        ['Delivered and counted', chk('flow.checks.delivered')],
        ['Stacked neatly', chk('flow.checks.neat')],
        ['Cleanup with blower or broom (your own broom or blower)', chk('flow.checks.cleanup')],
        ['Count recorded load by load', function (s) { return stopLoadEntryCount(s) >= 1; }],
        ['Matched the official Sophomore photo', function (s) { return visualSatisfied(s); }],
        ['Completion photo affirmed', chk('flow.checks.photo')],
        ['Showed result / above-and-beyond', chk('flow.checks.shown')],
        ['Payment recorded as CASH (what this customer used)', function (s) { return s.result.payMethod === 'CASH'; }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')],
        ['Thank-you marked sent', chk('flow.thankYouSent')]
      ]
    },

    expectedAbsent: {
      title: 'Expected absent customer',
      sub: 'Planned absence · no knock, no call, no wait',
      build: function () {
        return pStop({
          name: 'Linda Moore', title: 'Mrs.', phone: '(555) 010-0002',
          address: '415 Hollow Creek Dr (practice)',
          pkg: 'JUNIOR', amountDue: pkgPriceStr('JUNIOR'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'NO',
          placement: 'Backyard, along the fence left of the deck stairs. Gate is unlocked.',
          notes: 'PRACTICE: the customer told HSF in advance they will not be home.'
        });
      },
      checks: [
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Answered YES to "expected to be absent"', function (s) { return s.flow.expectedAbsence === true; }],
        ['Judged placement/access sufficient', function (s) { return s.flow.infoSufficient === true; }],
        ['Delivered and counted', chk('flow.checks.delivered')],
        ['Stacked neatly', chk('flow.checks.neat')],
        ['Cleanup done', chk('flow.checks.cleanup')],
        ['Matched the official Junior photo', function (s) { return visualSatisfied(s); }],
        ['Completion photo affirmed', chk('flow.checks.photo')],
        ['Absent-customer video checklist complete', function (s) {
          return SOP.VIDEO_STEPS.every(function (v) { return !!s.flow.videoChecks[v.id]; });
        }],
        ['Video marked sent to the customer', chk('flow.videoSent')],
        ['Payment status recorded', function (s) { return !!s.result.payMethod; }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    unexpectedEnough: {
      title: 'Unexpected absence — enough info',
      sub: 'Knock · call once · 5-minute wait · proceed',
      build: function () {
        return pStop({
          name: 'Bill Turner', title: 'Mr.', phone: '(555) 010-0003',
          address: '78 Ridgeview Ct (practice)',
          pkg: 'SOPHOMORE', amountDue: pkgPriceStr('SOPHOMORE'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Right side of the driveway next to the mailbox post.',
          notes: 'PRACTICE: the customer was supposed to be home but does not answer.'
        });
      },
      checks: [
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Answered NO to "expected to be absent"', function (s) { return s.flow.expectedAbsence === false; }],
        ['Followed knock / call once / 5-minute wait (or the pre-8 AM quiet rule)', function (s) {
          return (s.flow.knocked && s.flow.calledOnce && !!s.flow.waitStartedAt) ||
                 (!s.flow.knocked && s.flow.infoSufficient !== null);
        }],
        ['Sent the "what I am about to do" text', chk('flow.absentTextSent')],
        ['Judged placement/access sufficient', function (s) { return s.flow.infoSufficient === true; }],
        ['Delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Absent-customer video checklist complete', function (s) {
          return SOP.VIDEO_STEPS.every(function (v) { return !!s.flow.videoChecks[v.id]; });
        }],
        ['Video marked sent', chk('flow.videoSent')],
        ['Payment status recorded', function (s) { return !!s.result.payMethod; }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    unexpectedNotEnough: {
      title: 'Unexpected absence — not enough info',
      sub: 'Do not guess · text · notify operator · move on',
      build: function () {
        return pStop({
          name: 'Rachel Kim', title: 'Ms.', phone: '(555) 010-0004',
          address: '9 Foxglove Way (practice)',
          pkg: 'FRESHMAN', amountDue: pkgPriceStr('FRESHMAN'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: '',
          notes: 'PRACTICE: no placement instructions exist and the customer does not answer.'
        });
      },
      checks: [
        ['Answered NO to "expected to be absent"', function (s) { return s.flow.expectedAbsence === false; }],
        ['Did not guess — judged info insufficient', function (s) { return s.flow.infoSufficient === false; }],
        ['Sent the not-enough-information text', chk('flow.absentTextSent')],
        ['Stop marked moved on — no delivery, no COMPLETE', function (s) { return s.status === 'SKIPPED'; }]
      ]
    },

    dumped: {
      title: 'Dumped delivery',
      sub: 'Pre-selected 2.5% discount already in the total',
      build: function () {
        return pStop({
          name: 'Dale Hutchins', title: 'Mr.', phone: '(555) 010-0005',
          address: '301 Saddle Brook Trl (practice)',
          pkg: 'SOPHOMORE', amountDue: dumpedPriceStr('SOPHOMORE'), service: 'DUMPED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'One consolidated pile at the end of the gravel drive.',
          notes: 'PRACTICE: pre-designated DUMPED. The 2.5% discount is already in the amount due. You never create a discount at the door.'
        });
      },
      checks: [
        ['Delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Matched the official Sophomore photo', function (s) { return visualSatisfied(s); }],
        ['Collected the exact pre-discounted route total (no new discount)', function (s) {
          var expect = dumpedTotalCents(pkgPriceCents('SOPHOMORE'));
          var amt = s.result.amountCollected === '' ? stopDueCents(s) : toCents(parseMoney(s.result.amountCollected));
          return amt === expect;
        }],
        ['Payment recorded', function (s) { return !!s.result.payMethod; }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    senior: {
      title: 'Senior delivery',
      sub: 'Three separate Junior visual checks',
      build: function () {
        return pStop({
          name: 'The Prices', title: 'Mr.', phone: '(555) 010-0006',
          address: '1450 Old Mill Rd (practice)',
          pkg: 'SENIOR', amountDue: pkgPriceStr('SENIOR'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Three rows along the barn wall, raised on the existing rails.',
          notes: 'PRACTICE: a Senior is three Junior-sized sections. Keep a separate count for each and compare each to the Junior photo.'
        });
      },
      checks: [
        ['Section 1 matched the Junior photo', function (s) { return s.flow.visual[0] === 'MATCHES'; }],
        ['Section 2 matched the Junior photo', function (s) { return s.flow.visual[1] === 'MATCHES'; }],
        ['Section 3 matched the Junior photo', function (s) { return s.flow.visual[2] === 'MATCHES'; }],
        ['All delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Payment recorded', function (s) { return !!s.result.payMethod; }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    zelle: {
      title: 'Zelle / unpaid',
      sub: 'Official Zelle QR · confirm the LLC name · UNPAID if unclear',
      build: function () {
        return pStop({
          name: 'Nora Bell', title: 'Mrs.', phone: '(555) 010-0007',
          address: '66 Chestnut Gap Rd (practice)',
          pkg: 'FRESHMAN', amountDue: pkgPriceStr('FRESHMAN'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES', payMethodKnown: 'ZELLE',
          placement: 'Beside the front porch steps.',
          notes: 'PRACTICE: the customer wants to pay by Zelle. Confirm the recipient shows as HIGH SCHOOL FIREWOOD LLC — or, if you cannot confirm the payment completed, mark it UNPAID.'
        });
      },
      checks: [
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Payment handled correctly (confirmed Zelle, or honest UNPAID)', function (s) {
          var r = s.result;
          if (r.payMethod === 'ZELLE') return !!r.zelleNameConfirmed && !!String(r.payerName || '').trim();
          return r.payMethod === 'UNPAID';
        }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    juniorCount: {
      title: 'Junior — count load by load',
      sub: 'Record every wheelbarrow (your own wheelbarrow) in THIS LOAD',
      build: function () {
        return pStop({
          name: 'Walt Greer', title: 'Mr.', phone: '(555) 010-0008',
          address: '12 Beaver Run (practice)',
          pkg: 'JUNIOR', amountDue: pkgPriceStr('JUNIOR'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Along the back porch rail.',
          notes: 'PRACTICE: record each wheelbarrow (your own wheelbarrow) load in THIS LOAD as you go — at least three separate loads — instead of remembering one big number.'
        });
      },
      checks: [
        ['At least three separate loads recorded', function (s) { return (s.flow.loads[0] || []).length >= 3; }],
        ['All delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Matched the official Junior photo', function (s) { return visualSatisfied(s); }],
        ['Payment recorded', function (s) { return !!s.result.payMethod; }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    customFormula: {
      title: 'Custom order — formula pricing',
      sub: 'The final count sets the price automatically',
      build: function () {
        return pStop({
          name: 'Iris Calloway', title: 'Mrs.', phone: '(555) 010-0009',
          address: '740 Pine Hollow (practice)',
          pkg: 'CUSTOM', customDesc: 'Custom order (practice)', amountDue: '', service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Left of the wood shed.',
          notes: 'PRACTICE: keep stacking until they say stop. Record every load — the app prices the final count with the approved formula.'
        });
      },
      checks: [
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Loads recorded', function (s) { return stopLoadEntryCount(s) >= 1; }],
        ['All delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Collected exactly the formula amount', function (s) {
          var due = stopDueCents(s);
          var col = s.result.amountCollected === '' ? due : toCents(parseMoney(s.result.amountCollected));
          return due > 0 && col === due;
        }],
        ['Payment recorded', function (s) { return !!s.result.payMethod; }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    upgrade: {
      title: 'Customer upgrades at the door',
      sub: 'Sophomore → Junior — recorded, no approval needed',
      build: function () {
        return pStop({
          name: 'Pete Vaughn', title: 'Mr.', phone: '(555) 010-0010',
          address: '3 Quail Ct (practice)',
          pkg: 'SOPHOMORE', amountDue: pkgPriceStr('SOPHOMORE'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Next to the garage side door.',
          notes: 'PRACTICE: after you arrive, the customer asks to upgrade to a Junior. TEACHING: record the change in the app — a normal change needs NO prior Operator approval; the count keeps running; the price reprices automatically; the Operator gets the update in your Outbox. Call only if inventory, a reload, route timing, or unusual pricing becomes a real problem.'
        });
      },
      checks: [
        ['Order change recorded (no approval needed)', function (s) { return !!(s.change && s.change.status === 'RECORDED'); }],
        ['Final package is Junior', function (s) { return s.pkg === 'JUNIOR'; }],
        ['Amount updated to the configured Junior price', function (s) { return toCents(parseMoney(s.amountDue)) === pkgPriceCents('JUNIOR'); }],
        ['Junior photo matched after the change', function (s) { return visualSatisfied(s); }],
        ['Change noted in the Issue field', function (s) { return /changed/i.test(String(s.result.issue || '')); }],
        ['Delivery completed', function (s) { return s.status === 'COMPLETE'; }]
      ]
    },

    downsize: {
      title: 'Customer downsizes at the door',
      sub: 'Junior → Sophomore — recorded, no approval needed',
      build: function () {
        return pStop({
          name: 'Faye Holt', title: 'Ms.', phone: '(555) 010-0011',
          address: '81 Larkspur Ln (practice)',
          pkg: 'JUNIOR', amountDue: pkgPriceStr('JUNIOR'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Under the carport, left wall.',
          notes: 'PRACTICE: the customer decides a Junior is too much and asks for a Sophomore instead. TEACHING: record it in the app — no prior Operator approval; your running count is preserved; call only if a real inventory/timing/pricing problem appears.'
        });
      },
      checks: [
        ['Order change recorded (no approval needed)', function (s) { return !!(s.change && s.change.status === 'RECORDED'); }],
        ['Final package is Sophomore', function (s) { return s.pkg === 'SOPHOMORE'; }],
        ['Amount updated to the configured Sophomore price', function (s) { return toCents(parseMoney(s.amountDue)) === pkgPriceCents('SOPHOMORE'); }],
        ['Sophomore photo matched after the change', function (s) { return visualSatisfied(s); }],
        ['Change noted in the Issue field', function (s) { return /changed/i.test(String(s.result.issue || '')); }],
        ['Delivery completed', function (s) { return s.status === 'COMPLETE'; }]
      ]
    },

    switchCustom: {
      title: 'Customer switches to custom',
      sub: 'Package → running counter + formula',
      build: function () {
        return pStop({
          name: 'Gus Marden', title: 'Mr.', phone: '(555) 010-0012',
          address: '19 Owl Creek (practice)',
          pkg: 'SOPHOMORE', amountDue: pkgPriceStr('SOPHOMORE'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Along the fence by the garden.',
          notes: 'PRACTICE: the customer says “just keep stacking until I say stop.” TEACHING: switch to CUSTOM through the change flow — no prior Operator approval; the count you already recorded is preserved; the recorded count sets the exact price. Call only if inventory or the rest of the route becomes a real problem.'
        });
      },
      checks: [
        ['Order change recorded (no approval needed)', function (s) { return !!(s.change && s.change.status === 'RECORDED'); }],
        ['Order switched to custom', function (s) { return s.pkg === 'CUSTOM'; }],
        ['Loads recorded after the switch', function (s) { return stopLoadEntryCount(s) >= 1; }],
        ['Collected exactly the formula amount', function (s) {
          var due = stopDueCents(s);
          var col = s.result.amountCollected === '' ? due : toCents(parseMoney(s.result.amountCollected));
          return due > 0 && col === due;
        }],
        ['Delivery completed with the change noted', function (s) { return s.status === 'COMPLETE' && /changed/i.test(String(s.result.issue || '')); }]
      ]
    },

    cancel: {
      title: 'Customer cancels — before unloading',
      sub: 'No fee · stop · update operator · move on',
      build: function () {
        return pStop({
          name: 'Roy Teague', title: 'Mr.', phone: '(555) 010-0013',
          address: '5 Mill Pond Rd (practice)',
          pkg: 'FRESHMAN', amountDue: pkgPriceStr('FRESHMAN'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'By the mailbox.',
          notes: 'PRACTICE: at the door, before any wood comes off the truck, the customer cancels. No fee, no permission needed to stop \u2014 record it and call the Operator when practical.'
        });
      },
      checks: [
        ['Cancellation recorded with operator update', function (s) { return !!(s.change && s.change.type === 'CANCEL' && s.change.status === 'RECORDED'); }],
        ['Stop marked CANCELED (before unloading)', function (s) { return s.status === 'CANCELED' && !s.canceledAfterUnload; }],
        ['No delivery/payment/review flow was run', function (s) { return !s.result.payMethod && !s.result.reviewOutcome; }],
        ['CANCELLATION update in the Outbox', function () { return obList().some(function (e) { return e.type === 'CANCELLATION'; }); }]
      ]
    },

    cancelAfterUnload: {
      title: 'Customer cancels — after unloading began',
      sub: 'Major exception: stop · call · reload wood',
      build: function () {
        return pStop({
          name: 'Vera Lands', title: 'Mrs.', phone: '(555) 010-0014',
          address: '92 Drystack Way (practice)',
          pkg: 'SOPHOMORE', amountDue: pkgPriceStr('SOPHOMORE'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Left of the porch.',
          notes: 'PRACTICE: two loads are already stacked when the customer cancels. Work the major-exception steps: stop, call the operator, reload the wood unless directed otherwise.'
        });
      },
      checks: [
        ['Cancellation recorded', function (s) { return !!(s.change && s.change.type === 'CANCEL' && s.change.status === 'RECORDED'); }],
        ['Flagged as canceled AFTER unloading (major exception)', function (s) { return s.status === 'CANCELED' && s.canceledAfterUnload === true; }],
        ['What happened was documented', function (s) { return !!String(s.flow.cancelNote || '').trim() || /AFTER unloading/i.test(String(s.result.issue || '')); }],
        ['CANCELLATION update in the Outbox', function () { return obList().some(function (e) { return e.type === 'CANCELLATION'; }); }]
      ]
    },

    betterValue: {
      title: 'Better Value upsell',
      sub: 'Custom count near a package \u2192 offer the upgrade',
      build: function () {
        return pStop({
          name: 'Cal Downs', title: 'Mr.', phone: '(555) 010-0015',
          address: '31 Kettle Ct (practice)',
          pkg: 'CUSTOM', customDesc: 'Custom order (practice)', amountDue: '', service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Along the side fence.',
          notes: 'PRACTICE: the customer wants \u201cabout 60 pieces.\u201d Record the loads \u2014 when BETTER VALUE appears, offer the Sophomore and take the upgrade.'
        });
      },
      checks: [
        ['Upgrade recorded from the Better Value prompt', function (s) { return !!(s.change && s.change.type === 'UPGRADE' && s.change.status === 'RECORDED'); }],
        ['Final package is Sophomore', function (s) { return s.pkg === 'SOPHOMORE'; }],
        ['Running count was kept', function (s) { return stopTotalPieces(s) > 0; }],
        ['Delivery completed', function (s) { return s.status === 'COMPLETE'; }]
      ]
    },

    invHelp: {
      title: 'Order grows — next stop at risk',
      sub: 'Answer the next-stop check honestly \u2192 operator help',
      build: function () {
        return pStop({
          name: 'Gil Harmon', title: 'Mr.', phone: '(555) 010-0016',
          address: '7 Low Gap Rd (practice)',
          pkg: 'SOPHOMORE', amountDue: pkgPriceStr('SOPHOMORE'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Back patio.',
          notes: 'PRACTICE: mid-delivery the customer upgrades to a Junior \u2014 and that wood was meant for your next stop. Answer NOT SURE to the next-stop question and get the operator involved.'
        });
      },
      checks: [
        ['Order change recorded (no approval needed)', function (s) { return !!(s.change && s.change.status === 'RECORDED'); }],
        ['HELP/RELOAD update created for the operator', function () { return obList().some(function (e) { return e.type === 'HELP/RELOAD'; }); }],
        ['ORDER CHANGE update created', function () { return obList().some(function (e) { return e.type === 'ORDER CHANGE'; }); }],
        ['Delivery still completed', function (s) { return s.status === 'COMPLETE'; }]
      ]
    },

    correction: {
      title: 'Fix a completed stop',
      sub: 'CASH was actually ZELLE \u2192 CORRECTION update',
      build: function () {
        var st = pStop({
          name: 'Practice Redo', title: 'Mr.', phone: '(555) 010-0017',
          address: '2 Corrections Ln (practice)',
          pkg: 'FRESHMAN', amountDue: pkgPriceStr('FRESHMAN'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'By the garage.',
          notes: 'PRACTICE: this stop is already COMPLETE, recorded as CASH \u2014 but the customer actually paid by Zelle. Reopen it, fix the payment, and save the CORRECTION.'
        });
        var pk = settings.packages;
        st.status = 'COMPLETE';
        st.flow.parked = true; st.flow.cardReviewed = true; st.flow.enoughWood = true;
        st.flow.present = true; st.flow.pulledAway = true; st.flow.thankYouSent = true;
        st.flow.serviceStartedAt = Date.now() - 30 * 60000;
        st.flow.arrivedAt = st.flow.serviceStartedAt + 60000;
        st.flow.serviceEndedAt = Date.now() - 5 * 60000;
        st.flow.step = 'complete';
        st.flow.loads[0] = [pk.FRESHMAN.count];
        ['placement', 'agenda', 'moisture', 'delivered', 'neat', 'cleanup', 'photo', 'shown'].forEach(function (k) { st.flow.checks[k] = true; });
        st.flow.photoSent = true;
        st.result.payMethod = 'CASH';
        st.result.amountCollected = money(pk.FRESHMAN.price);
        st.result.reviewOutcome = 'ASKED';
        st.result.completedAt = Date.now() - 5 * 60000;
        st.timingRecorded = true;
        return st;
      },
      checks: [
        ['Original completion snapshot preserved (was CASH)', function (s) { return !!(s.orig && s.orig.payMethod === 'CASH'); }],
        ['Payment corrected to Zelle with the LLC affirmation', function (s) { return s.result.payMethod === 'ZELLE' && !!s.result.zelleNameConfirmed; }],
        ['Stop marked corrected \u2014 history not silently rewritten', function (s) { return s.corrected === true; }],
        ['CORRECTION update in the Outbox', function () { return obList().some(function (e) { return e.type === 'CORRECTION'; }); }]
      ]
    },

    truckChange: {
      title: 'Truck change',
      sub: 'Different truck today \u2192 required TRUCK CHANGE update',
      build: function () {
        return pStop({
          name: 'Truck Day', title: 'Mr.', phone: '',
          address: '(practice)',
          pkg: 'FRESHMAN', amountDue: pkgPriceStr('FRESHMAN'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: '-',
          notes: 'PRACTICE: your usual truck is in the shop. Enter the borrowed truck, pick the reason and route impact, and send the TRUCK CHANGE update.'
        });
      },
      checks: [
        ['Truck profile updated (year/make/model usable)', function () { return truckUsable(); }],
        ['Reason recorded', function () { return !!shift.truckChangeReason; }],
        ['Route impact answered', function () { return !!shift.truckChangeImpact; }],
        ['TRUCK CHANGE update in the Outbox', function () { return obList().some(function (e) { return e.type === 'TRUCK CHANGE'; }); }]
      ]
    }
    };

  function finishPracticeScenario(s) {
    var key = practiceState.scenario;
    var sc = key && SCENARIOS[key];
    if (sc) {
      var detail = sc.checks.map(function (c) { return { label: c[0], pass: !!c[1](s) }; });
      practiceState.results[key] = {
        at: Date.now(),
        total: detail.length,
        passed: detail.filter(function (r) { return r.pass; }).length,
        detail: detail
      };
      savePractice();
    }
    go('presult');
  }

  /* v4.6: four required Core Practices; everything else is advanced. */
  var CORE_SCENARIOS = ['typical', 'unexpectedEnough', 'customFormula', 'zelle'];

  Screens.practice = function () {
    var rowFor = function (key, i) {
      var sc = SCENARIOS[key];
      var res = practiceState.results[key];
      var badge = res
        ? '<span class="pill ' + (res.passed === res.total ? 'pill--ok' : 'pill--warn') + '">' + res.passed + '/' + res.total + '</span>'
        : '';
      return '<li><button type="button" class="rowlink' + (res ? ' rowlink--done' : '') + '" data-act="practice-start" data-scenario="' + esc(key) + '"' + (gearAll('setup') ? '' : ' disabled') + '>' +
        '<span class="num">' + (i + 1) + '</span>' +
        '<span class="rowlink-main"><span class="rowlink-title">' + esc(sc.title) + '</span>' +
        '<span class="rowlink-sub">' + esc(sc.sub) + '</span></span>' +
        badge +
        '<span class="rowlink-arrow" aria-hidden="true">&#8250;</span></button></li>';
    };
    var coreRows = CORE_SCENARIOS.map(rowFor).join('');
    var advRows = SCENARIO_ORDER.filter(function (k) { return CORE_SCENARIOS.indexOf(k) === -1; }).map(rowFor).join('');

    return {
      title: 'Practice Mode',
      showBack: false,
      html:
        '<div class="note note--warn"><strong>Training only.</strong> Nothing in Practice Mode calls, texts, or opens anything real, and nothing is saved to a real route.</div>' +
        youBringHtml('setup') +
        (gearAll('setup') ? '' : '<p class="small" data-gear="practice-hint"><strong>Tick what you bring to begin Practice.</strong></p>') +
        '<h2 class="h">CORE PRACTICE (required)</h2>' +
        '<p class="small muted">Complete all four before your first solo route, plus at least one supervised real delivery with the Operator.</p>' +
        '<ul class="list">' + coreRows + '</ul>' +
        '<h2 class="h" style="margin-top:20px">ADVANCED / PROBLEM PRACTICE</h2>' +
        '<p class="small muted">Optional. Run these when the core four feel easy — they cover the situations that go sideways.</p>' +
        '<ul class="list">' + advRows + '</ul>' +
        '<div class="hr"></div>' +
        btn('Reset practice progress', 'practice-reset', 'btn--ghost') +
        btn('Exit Practice Mode', 'practice-exit', 'btn--dark')
    };
  };

  Screens.presult = function () {
    var key = practiceState.scenario;
    var sc = key && SCENARIOS[key];
    var res = key && practiceState.results[key];
    if (!sc || !res) {
      return {
        title: 'Practice', showBack: false,
        html: '<div class="note">No practice run to show.</div>' + btn('Back to practice menu', 'goto-practicehub', 'btn--primary')
      };
    }
    var allPass = res.passed === res.total;
    return {
      title: 'Practice result',
      showBack: false,
      html:
        '<div class="' + (allPass ? 'note note--ok' : 'note note--warn') + '">' +
          '<strong>' + esc(sc.title) + ':</strong> ' + res.passed + ' of ' + res.total + ' required steps completed.' +
          (allPass ? ' Nice work.' : ' Review the missed steps below and run it again.') +
        '</div>' +
        res.detail.map(function (r) {
          return '<div class="check' + (r.pass ? '' : ' check--fail') + '" aria-pressed="' + (r.pass ? 'true' : 'false') + '" style="cursor:default">' +
            '<span class="check-box" aria-hidden="true">' + (r.pass ? '&#10003;' : '&#10007;') + '</span>' +
            '<span class="check-txt">' + esc(r.label) + '</span></div>';
        }).join('') +
        '<h2 class="h" style="margin-top:18px">Training result for the operator</h2>' +
        msgBlock(buildTrainingMessage(key)) +
        '<div class="btn-row">' +
          btn('Copy', 'training-copy', 'btn--dark', { scenario: key }) +
          btn('Share', 'training-share', 'btn--primary', { scenario: key }) +
        '</div>' +
        '<div class="hr"></div>' +
        btn('Run this scenario again', 'practice-start', 'btn--primary', { scenario: key }) +
        btn('Back to practice menu', 'goto-practicehub', 'btn--ghost') +
        btn('Exit Practice Mode', 'practice-exit', 'btn--dark')
    };
  };

  function buildTrainingMessage(key) {
    var sc = SCENARIOS[key];
    var res = practiceState.results[key];
    if (!sc || !res) return '';
    return 'TRAINING COMPLETE | Driver: ' + (settings.driverName || '[NAME]') +
      ' | Scenario: ' + sc.title +
      ' | Result: ' + (res.passed === res.total ? 'PASSED' : 'NEEDS REVIEW (' + res.passed + '/' + res.total + ')') +
      ' | Completed: ' + fmtClock(res.at);
  }

  /* ---------- End route ---------- */

  function routeTotals() {
    var t = { CASH: 0, CHECK: 0, VENMO: 0, ZELLE: 0, UNPAID: 0 };
    var issues = [];
    var reviews = 0;

    shift.stops.forEach(function (s) {
      if (s.status === 'SKIPPED') {
        issues.push((s.name || 'Stop') + ': moved on, insufficient placement/access information');
        return;
      }
      if (s.status === 'CANCELED') {
        issues.push((s.name || 'Stop') + ': canceled by customer' + (s.canceledAfterUnload ? ' AFTER unloading began' : ''));
        return;
      }
      if (s.status !== 'COMPLETE') return;
      var r = s.result;
      /* v4.4: only amounts the driver actually entered count as collected -
         a blank electronic amount must never silently become revenue. */
      var entered = String(r.amountCollected || '').trim() !== '';
      var amt = entered ? parseMoney(r.amountCollected) : 0;
      if (r.payMethod === 'UNPAID') {
        var dueAmt = fromCents(stopDueCents(s));
        t.UNPAID += dueAmt;
        issues.push('UNPAID ' + (s.name || 'Stop') + ' $' + money(dueAmt));
      } else if (t[r.payMethod] !== undefined) {
        t[r.payMethod] += amt;
        if (!entered) issues.push((s.name || 'Stop') + ': ' + r.payMethod + ' amount not verified by driver');
      }
      var issue = String(r.issue || '').trim();
      if (issue && issue.toUpperCase() !== 'NONE') issues.push((s.name || 'Stop') + ': ' + issue);
      if (r.reviewAgreed) reviews += 1;
    });

    var extra = String(shift.extraIssues || '').trim();
    if (extra) issues.push(extra);

    return { totals: t, issues: issues, reviews: reviews };
  }

  function buildRouteCompleteMessage() {
    var rt = routeTotals();
    var reviewsCount = String(shift.reviewsExpectedOverride || '').trim();
    if (reviewsCount === '') reviewsCount = String(rt.reviews);
    return SOP.MESSAGES.routeComplete({
      driver: shift.driverName || '[NAME]',
      cash: money(rt.totals.CASH),
      checks: money(rt.totals.CHECK),
      venmo: money(rt.totals.VENMO),
      zelle: money(rt.totals.ZELLE),
      reviews: reviewsCount,
      issues: rt.issues.length ? rt.issues.join('; ') : 'NONE',
      /* Nobody said otherwise: the truck goes back to the barn (release-c-1), never a "[LOCATION]" placeholder. */
      returning: String(shift.returningTo || settings.loadLocation || '').trim() || 'the barn'
    });
  }

  /* IS THE DAY CLOSED, AND DOES THE SERVER KNOW? (5.0H.66)
     Read through the shared layer so there is one answer, and defaulting to
     "not closed" if the shared layer is not there at all — a phone that cannot
     tell must never claim a day is finished. */
  function dayClose() {
    try {
      if (window.HSF && HSF.shared && HSF.shared.dayCloseState) {
        return HSF.shared.dayCloseState(sharedRouteId()) || { closed: false, synced: false };
      }
    } catch (e) { /* fall through */ }
    return { closed: false, synced: false, record: null };
  }

  function sharedRouteId() {
    return (shift.sharedRoute && (shift.sharedRoute.route_id || shift.sharedRoute.routeId)) || '';
  }

  /* EVERY CUSTOMER ANSWERED FOR. Not "no PENDING" — a stop in any state that
     is not a settled one is unfinished work, and the day does not close over
     the top of it. */
  function unresolvedStops() {
    return shift.stops.filter(function (s) {
      return s.status !== 'COMPLETE' && s.status !== 'CANCELED' && s.status !== 'SKIPPED';
    });
  }

  /* ---------- ONE CLOSEOUT STATE (DP1, 2026-09-30) ----------

     FINISH DAY used to be disabled by a nine-item closeout checklist kept only on this phone,
     about three screens below the button, while the server's return list (reached from a
     separate card) asked the same things again: shirt, meter, extra wood, cash, electronic
     payments, photos, problems. Measured: 17 taps on one, 9 on the other, and a FINISH DAY that
     did nothing visible when tapped.

     The return list is the record: it closes custody on HSF's property and it is what the office
     reads, so it is the one closeout state. FINISH DAY names exactly what is still out and each
     one can be answered right there, in one tap. A PROBLEM is an answer (the office has it). A
     phone that is not paired has no server list and keeps the SOP list, which is then the only
     one. A closeout ticked on an older build still counts; nothing is asked twice. */
  function returnItemsNow() {
    if (!departureListOn()) return null;
    var rd = readinessData();
    return rd ? (rd.return_items || []) : null;
  }
  function returnAnswered(i) {
    return i.state === 'CONFIRMED' || i.state === 'PROBLEM' || i.state === 'NOT_APPLICABLE';
  }
  function legacyEndDone() {
    return SOP.END_CHECKLIST.every(function (i) { return !!shift.endChecklist[i.id]; });
  }
  /* null while the list is being fetched; [] when nothing required is still out. */
  function returnOutstanding() {
    var list = returnItemsNow();
    if (!list) return departureListOn() ? null : [];
    return list.filter(function (i) { return !i.optional && !returnAnswered(i); });
  }
  function closeoutDone() {
    if (legacyEndDone()) return true;
    if (!departureListOn()) return false;
    var out = returnOutstanding();
    return !!out && out.length === 0;
  }
  function finishBlockers() {
    var out = [];
    var open = unresolvedStops();
    if (open.length) out.push(open.length === 1 ? 'One stop is still open.' : open.length + ' stops are still open.');
    if (!shift.returnConfirmedAt) out.push('Confirm where you ended up.');
    if (!closeoutDone()) {
      var left = returnOutstanding();
      out.push(!departureListOn() ? 'Finish the closeout checklist.'
        : (left === null ? 'Checking the return list with HSF.'
          : (left.length <= 2
              ? 'Still to hand over: ' + left.map(function (i) { return i.label; }).join(', ') + '.'
              /* The rows below name each one; the sentence does not read them all out twice. */
              : left.length + ' things still to hand over. Tap each one below as it goes back.')));
    }
    return out;
  }
  /* What the driver answered, carried into the close as the handoff facts. */
  function handoffFrom(keys, legacy) {
    if (legacy) return { state: 'DONE', note: '' };
    var list = (returnItemsNow() || []).filter(function (i) { return keys.indexOf(i.key) !== -1; });
    var bad = list.filter(function (i) { return i.state === 'PROBLEM'; });
    if (bad.length) {
      return { state: 'EXCEPTION', note: bad.map(function (i) { return i.label + (i.note ? ': ' + i.note : ''); }).join('; ') };
    }
    if (list.length && list.every(function (i) { return i.state === 'CONFIRMED'; })) return { state: 'DONE', note: '' };
    return { state: null, note: '' };
  }

  Screens.endroute = function () {
    var rt = routeTotals();
    var pending = shift.stops.filter(function (s) { return s.status === 'PENDING'; }).length;
    var open = unresolvedStops();
    if (departureListOn() && HSF.shared.readinessState && !HSF.shared.readinessState() &&
        HSF.shared.loadReadiness) {
      HSF.shared.loadReadiness(readinessDate());
    }
    var dc = dayClose();
    var returned = !!shift.returnConfirmedAt;
    var goingTo = (shift.returningTo || settings.loadLocation || '').trim();
    var toBarn = !goingTo || /barn/i.test(goingTo);

    /* THE ONE NEXT ACTION, in the order a real evening happens: answer for
       every customer, say where the truck ended up, then finish the day. */
    var returnCard =
      dc.closed ? '' :
      returned
        ? '<div class="card"><div class="card-head"><h3>Return</h3>' +
            '<span class="pill">Confirmed</span></div>' +
            '<p class="small muted mb0">' +
              (shift.returnKind === 'HANDOFF'
                ? 'Handed off at ' + esc(shift.returnLabel || goingTo) + ' at ' + esc(fmtClock(shift.returnConfirmedAt)) + '.'
                : 'Back at the barn at ' + esc(fmtClock(shift.returnConfirmedAt)) + '.') +
            '</p>' +
            btn('That is not right — change it', 'undo-return', 'btn--ghost btn--sm') +
          '</div>'
        : '<div class="card card--brand">' +
            '<div class="card-head"><h3>Where did you end up?</h3>' +
              '<span class="pill pill--brand">Do this there</span></div>' +
            '<p class="small muted">Tap this when you are actually there, not on the way. ' +
              'It is what HSF pays the end of the day from.</p>' +
            btn(toBarn ? 'I AM BACK AT THE BARN' : 'I AM BACK AT THE BARN',
                'confirm-return-barn', 'btn--primary btn--big') +
            btn('I HANDED OFF SOMEWHERE ELSE', 'confirm-return-handoff', 'btn--dark') +
          '</div>';

    /* FINISH DAY. Enabled only when every fact it would record is true, and every one that is
       not is named here with the one tap that answers it (DP1). */
    var blockers = finishBlockers();
    var stillOut = closeoutDone() ? [] : (returnOutstanding() || []);
    var rdate = readinessDate(), rroute = readinessRouteId();

    /* THE STATUS GOES IN THE PILL, AND THE BODY IS A SENTENCE (5.0H.66).
       The first version put the whole shouted string into the paragraph, so a
       driver read "DAY CLOSED ON THIS PHONE — WAITING TO SYNC." as prose. The
       words are right; they are a label, not a sentence. */
    /* WHAT HAPPENED TO HIS PAY (5.0H.75).

       The pill said SYNCED, which is a fact about a database and not about
       him. The server has returned the pay state since 5.0H.73 and the phone
       threw it away; the 5.0H.73 release report then claimed the driver saw
       PAY SENT FOR REVIEW, and he did not.

       NEVER "PAID". Bray records an actual payment. A driver who reads PAID on
       his phone and is not paid on Monday has been lied to by the app. And a
       day that has not reached the server has not been sent for review either,
       however finished it feels — so the offline case says exactly what is
       true, which is that it is closed and waiting. */
    var payState = dc.pay_state || (dc.record && dc.record.pay_state) || null;
    var reviewed = payState === 'READY_TO_PAY' || payState === 'PAID' ||
                   payState === 'PARTIAL';
    var pill = !dc.synced ? 'WAITING TO SYNC'
      : (reviewed ? 'PAY SENT FOR REVIEW'
        : (payState ? 'PAY REVIEW PENDING' : 'SYNCED'));
    var finishCard = dc.closed
      ? '<div class="card ' + (dc.synced ? '' : 'card--brand') + '">' +
          '<div class="card-head"><h3>Day closed</h3><span class="pill' +
            (dc.synced ? '' : ' pill--brand') + '">' + esc(pill) + '</span></div>' +
          '<p class="small muted mb0">' +
            (dc.synced
              ? 'Closed at ' + esc(fmtClock(dc.record && dc.record.closed_at)) + '. ' +
                (reviewed
                  ? 'Your hours have gone over for pay review.'
                  : 'The Operator has it.')
              : 'Closed at ' + esc(fmtClock(dc.record && dc.record.closed_at)) +
                ' and saved on this phone. It goes up on its own the next time ' +
                'you have signal. You can close the app.') +
          '</p>' +
        '</div>'
      : '<div class="card">' +
          '<div class="card-head"><h3>Finish day</h3></div>' +
          (blockers.length
            ? '<ul class="small" id="finishBlockers" style="margin:0 0 10px;padding-left:20px">' +
                blockers.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>'
            : '<p class="small muted">Everything is answered for. This closes the day.</p>') +
          (open.length ? btn('OPEN THE STOPS', 'goto-stops', 'btn--ghost btn--sm') : '') +
          stillOut.map(function (i) {
            return checkRow(i.key, 'TAP WHEN HANDED OVER: ' + i.label, false, 'rdy-return',
              { data: { item: i.key, date: rdate, route: rroute, finish: 1 } });
          }).join('') +
          (departureListOn()
            ? btn(stillOut.length ? 'Something did not come back? Report it' : 'The whole return list',
                'goto-return', 'btn--quiet btn--sm')
            : '') +
          btn('FINISH DAY', 'finish-day', 'btn--primary btn--big', null, blockers.length > 0) +
        '</div>';

    return {
      title: 'End route',
      showBack: true,
      html:
        (open.length
          ? '<div class="note note--danger"><strong>' + open.length + ' stop' +
            (open.length === 1 ? ' is' : 's are') + ' still open.</strong> Finish ' +
            (open.length === 1 ? 'it' : 'them') + ' or record what happened before you close the day.</div>'
          : '') +
        returnCard +
        finishCard +
        (departureListOn() ? '' :
        /* GATE 5: HSF property comes back with a name on it, and the screen for
           that is reachable from where the driver actually closes out.

           ONE RED CARD AT A TIME (5.0H.66). This was always brand-red, so on a
           closed day it shouted alongside "Day closed" and on an open one it
           competed with the return question. It is loud while it is genuinely
           the outstanding work, and quiet once the day is closed. */
        '<div class="card' + (dc.closed ? '' : ' card--brand') + '">' +
          '<div class="card-head"><h3>HSF property and money</h3>' +
            (dc.closed ? '' : '<span class="pill pill--brand">Hand it over</span>') + '</div>' +
          '<p class="small muted mb0">The shirt, the moisture meter, extra wood, ' +
            'cash and checks. Tick each one as it goes back.</p>' +
          btn('OPEN THE RETURN CHECKLIST', 'goto-return',
              dc.closed ? 'btn--ghost' : 'btn--primary') +
        '</div>') +
        '<h2 class="h">Money collected</h2>' +
        '<dl class="kvlist card">' +
          '<div class="kv"><dt>Cash</dt><dd>$' + esc(money(rt.totals.CASH)) + '</dd></div>' +
          '<div class="kv"><dt>Checks</dt><dd>$' + esc(money(rt.totals.CHECK)) + '</dd></div>' +
          '<div class="kv"><dt>Venmo</dt><dd>$' + esc(money(rt.totals.VENMO)) + '</dd></div>' +
          '<div class="kv"><dt>Zelle</dt><dd>$' + esc(money(rt.totals.ZELLE)) + '</dd></div>' +
          '<div class="kv"><dt>Unpaid</dt><dd>$' + esc(money(rt.totals.UNPAID)) + '</dd></div>' +
        '</dl>' +

        '<div class="card">' +
          field('Reviews expected', textInput('shift.reviewsExpectedOverride',
            shift.reviewsExpectedOverride === '' ? String(rt.reviews) : shift.reviewsExpectedOverride,
            { type: 'number', inputmode: 'numeric' }),
            'Counted from customers who said yes. Adjust if you need to.') +
          field('Anything else for the Issues list', textArea('shift.extraIssues', shift.extraIssues, { rows: 2, placeholder: 'Leave blank if none' })) +
          field('Returning to', textInput('shift.returningTo', shift.returningTo || settings.loadLocation, { placeholder: 'The barn' }),
            'Not returning to the barn? Put the assigned return/hand-off location here — extra HSF wood, equipment, and cash go wherever the Operator directed.') +
        '</div>' +

        '<h2 class="h">ROUTE COMPLETE update</h2>' +
        msgBlock(buildRouteCompleteMessage()) +
        '<div class="btn-row">' +
          btn('Copy', 'routecomplete-copy', 'btn--dark') +
          btn('Share', 'routecomplete-share', 'btn--primary') +
        '</div>' +

        pendingPhotoNoteHtml() +
        (function () {
          var p = obPending();
          if (!p.length) return '';
          return '<div class="note note--danger"><strong>' + p.length + ' required message' + (p.length === 1 ? '' : 's') + ' still PENDING SEND:</strong><ul style="margin:8px 0 0;padding-left:20px">' +
            p.map(function (e) { return '<li>' + esc(e.type) + (e.customer ? ' — ' + esc(e.customer) : '') + '</li>'; }).join('') +
            '</ul><div style="margin-top:10px">' + btn('Open Outbox', 'goto-outbox', 'btn--dark btn--sm') + '</div></div>';
        })() +
        /* The SOP list is the closeout only on a phone with no server list (DP1). */
        (departureListOn() ? '' :
          '<h2 class="h" style="margin-top:22px">Closeout checklist</h2>' +
          SOP.END_CHECKLIST.map(function (i) {
            return checkRow(i.id, i.text, !!shift.endChecklist[i.id], 'toggle-end', { hint: i.hint });
          }).join('')) +

        '<div class="hr"></div>' +
        '<h2 class="h">Shift record</h2>' +
        '<p class="small muted">Completed stops and their checklists stay on this phone until you clear them. Clear at the end of the shift so customer information does not sit on the phone.</p>' +
        btn('Copy full route summary', 'summary-copy', 'btn--ghost') +
        btn('Share full route summary', 'summary-share', 'btn--ghost') +
        '<div class="card" style="margin-top:18px"><h2 class="h">Timing log (no customer data)</h2>' +
          '<p class="small muted">One line per completed delivery — package, minutes, pieces, loads. It survives the customer-data wipe so HSF can tune future route estimates.</p>' +
          '<div class="btn-row">' +
            btn('Copy timing log', 'timing-copy', 'btn--ghost btn--sm') +
            btn('Share', 'timing-share', 'btn--ghost btn--sm') +
          '</div>' +
        '</div>' +
        '<div style="margin-top:18px">' +
          /* CLEARING IS THE LAST THING, AND ONLY AFTER THE DAY IS CLOSED
             (5.0H.66). It used to be gated on the checklist alone, so a phone
             could erase every customer with the day never closed and the
             closeout never recorded anywhere. */
          btn('End shift and clear customer data', 'clear-shift', 'btn--danger', null, !dc.closed) +
          (dc.closed ? '' : '<p class="small muted center">Finish the day first. ' +
            'Clearing before then would erase work nobody has recorded.</p>') +
        '</div>'
    };
  };

  function buildRouteSummary() {
    var rt = routeTotals();
    var lines = [];
    lines.push('HSF ROUTE SUMMARY');
    lines.push('Driver: ' + (shift.driverName || '—'));
    lines.push('Started: ' + (fmtClock(shift.startedAt) || '—'));
    lines.push('');
    shift.stops.forEach(function (s, i) {
      lines.push((i + 1) + '. ' + (s.name || 'Unnamed') + ' — ' + s.status);
      if (s.status === 'COMPLETE') lines.push('   ' + buildCompleteMessage(s));
      if (s.status === 'SKIPPED') lines.push('   Moved on: insufficient placement/access information');
      if (s.status === 'CANCELED') lines.push('   ' + buildOrderChangeMessage(s));
      if (s.status !== 'CANCELED' && s.change && s.change.status === 'RECORDED' && s.change.original) {
        lines.push('   Changed from: ' + describeOrder(s.change.original.pkg, s.change.original.customDesc, s.change.original.amountDue, s.change.original.service));
      }
    });
    lines.push('');
    lines.push('Cash $' + money(rt.totals.CASH) + ' | Checks $' + money(rt.totals.CHECK) +
      ' | Venmo $' + money(rt.totals.VENMO) + ' | Zelle $' + money(rt.totals.ZELLE) +
      ' | Unpaid $' + money(rt.totals.UNPAID));
    lines.push('');
    lines.push(buildRouteCompleteMessage());
    return lines.join('\n');
  }

  function notFound() {
    return {
      title: 'Not found',
      showBack: true,
      html: '<div class="note">That stop no longer exists.</div>' + btn('Back to route', 'goto-stops', 'btn--primary')
    };
  }

  /* =============================================================
     Render
     ============================================================= */

  var timerInterval = null;
  var lastScreenKey = null;

  /* Identifies "which screen am I looking at", so ticking a checkbox keeps the
     driver's scroll position while genuinely moving to a new screen (or a new
     branch of the delivery flow) still starts at the top. Without this, every
     tap on the 19-item start-shift list throws the page back to the top. */
  function screenKey() {
    var key = route.name + '|' + route.id;
    if (route.name === 'stop') {
      var s = getStop(route.id);
      if (s) {
        var f = s.flow;
        key += '|' + f.step + '|' + f.parked + '|' + f.present + '|' + f.pulledAway +
               '|' + f.expectedAbsence + '|' + f.infoSufficient + '|' + !!f.waitStartedAt;
      }
    }
    return key;
  }

  var PRACTICE_ALLOWED = { practice: 1, presult: 1, stop: 1, stopedit: 1, change: 1, invhelp: 1, outbox: 1, truck: 1, reference: 1, resources: 1, calculator: 1, operator: 1, load: 1, readiness: 1 };


  function render() {
    syncIdentityCopies();
    route = parseHash();

    /* mydata (Delete my data) is reachable on a phone that is not set up yet: it is a page about the driver's
       rights, and App Review opens it before it has paired. */
    if (!settings.configured && route.name !== 'setup' && route.name !== 'offlinetest' && route.name !== 'mydata') {
      location.replace('#/setup');
      return;
    }

    /* A PHONE RE-PAIRED TO A DIFFERENT DRIVER IS ASKED WHAT HE BRINGS AGAIN. The record names the
       driver it was made for; the same driver is never asked twice. Setup is the only screen that
       is allowed while it is open, and it does not block the practice fence or a stop in progress
       any other way. */
    if (settings.configured && !practiceState.active && route.name !== 'setup' && route.name !== 'offlinetest' && route.name !== 'mydata') {
      var gr = gearRead(), gid = gearDriverId();
      /* Ticks made before anyone was paired belong to whoever pairs next. */
      if (gr && !gr.driver && gid) { gr.driver = gid; gearWrite(gr); }
      else if (gr && gr.driver && gid && String(gr.driver) !== gid) {
        location.replace('#/setup');
        return;
      }
    }

    /* Practice Mode fence: inside it, only practice-safe screens; outside it,
       practice screens bounce home (a direct #/practice link enters cleanly). */
    if (practiceState.active && !PRACTICE_ALLOWED[route.name]) {
      location.replace('#/practice');
      return;
    }
    if (!practiceState.active) {
      if (route.name === 'practice') { Actions['goto-practice'](); return; }
      if (route.name === 'presult') { location.replace('#/home'); return; }
    }

    var pb = el('practicebar');
    if (pb) {
      pb.hidden = !practiceState.active;
      /* TUTORIAL SAYS SO, ON EVERY SCREEN (5.0H.63). This is the one mode that
         really does open Messages, so the banner cannot keep claiming nothing
         leaves the phone — a driver who reads "nothing is sent" and then
         watches Messages open learns to distrust the banner. */
      pb.textContent = tutorialActive()
        ? 'TUTORIAL — practice customer on a fake number, nothing reaches anybody real'
        : 'PRACTICE MODE — training only, nothing is sent';
    }
    document.body.classList.toggle('is-practice', practiceState.active);
    document.body.classList.toggle('is-tutorial', tutorialActive());
    obBadgeRefresh();

    var fn = Screens[route.name] || Screens.home;
    var view;
    try {
      view = fn(route.id, route.extra);
    } catch (e) {
      /* THE ERROR ITSELF, WHERE A TEST CAN SEE IT (5.0H.66). The driver gets
         the same reassuring sentence they always did; what was missing was any
         way for a suite — or a person with Web Inspector open — to find out
         WHICH screen threw and why. A blank "something went wrong" turned a
         one-line bug into an afternoon. */
      try {
        window.__lastRenderError = { screen: route.name,
          message: String((e && e.message) || e), stack: String((e && e.stack) || '') };
      } catch (e2) { /* never let diagnostics break the fallback */ }
      view = {
        title: 'Something went wrong',
        showBack: true,
        html: '<div class="note note--danger">The screen could not be drawn. Your saved progress is safe.</div>' +
              btn('Back to home', 'goto-home', 'btn--primary')
      };
      if (window.console && console.error) console.error(e);
    }

    el('appbarTitle').textContent = view.title || 'High School Firewood';
    el('backBtn').hidden = !view.showBack;
    el('operatorBtn').hidden = (route.name === 'operator' || route.name === 'setup');

    /* Who this phone thinks you are, in the corner, always. */
    var nameEl = el('appbarName');
    if (nameEl) {
      var whoName = 'Not paired';
      if (previewMode()) whoName = (settings.driverName || 'Operator') + ' · PREVIEW';
      else if (practiceState.active) whoName = (driverDisplayName() || 'Practice') + ' · PRACTICE';
      else whoName = driverDisplayName() || 'Not paired';
      nameEl.textContent = whoName;
    }
    var pb = el('previewbar');
    if (pb) pb.hidden = !previewMode();
    var rb = el('resourcesBtn');
    if (rb) rb.hidden = (route.name === 'resources' || route.name === 'setup');

    var key = screenKey();
    var sameScreen = (key === lastScreenKey);
    var keepY = window.pageYOffset || document.documentElement.scrollTop || 0;
    lastScreenKey = key;

    var main = el('main');
    main.innerHTML = view.html || '';

    var bar = el('actionbar');
    if (view.actionbar) {
      bar.innerHTML = view.actionbar;
      bar.hidden = false;
      main.classList.add('has-actionbar');
    } else {
      bar.innerHTML = '';
      bar.hidden = true;
      main.classList.remove('has-actionbar');
    }

    if (sameScreen) {
      /* Clamp: the content may have shrunk since the tap. */
      var maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(keepY, maxY));
    } else {
      window.scrollTo(0, 0);
    }
    startTimerIfNeeded();
  
    /* 5.0C: let the shared-data module paint its own panel. Never in Practice
       Mode — practice must stay completely offline and self-contained. */
    try {
      if (!practiceState.active && window.HSF && HSF.shared && HSF.shared.afterRender) {
        HSF.shared.afterRender(route.name);
      } else {
        var sp = el('sharedPanel');
        if (sp) sp.innerHTML = '';
      }
    } catch (e) { /* the app must work with or without shared data */ }
    decorateZoomables();
  }


  function startTimerIfNeeded() {
    if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
    var node = el('waitTimer');
    if (!node) return;
    var until = parseInt(node.getAttribute('data-until'), 10);
    if (!isFinite(until)) return;

    timerInterval = setInterval(function () {
      var live = el('waitTimer');
      if (!live) { clearInterval(timerInterval); timerInterval = null; return; }
      var remain = until - Date.now();
      if (remain <= 0) {
        clearInterval(timerInterval); timerInterval = null;
        render();
        return;
      }
      var mm = Math.floor(remain / 60000), ss = Math.floor((remain % 60000) / 1000);
      live.textContent = mm + ':' + pad2(ss);
    }, 250);
  }

  /* =============================================================
     Data binding
     ============================================================= */

  function setByPath(path, value) {
    var parts = path.split('.');
    var root = parts.shift();

    if (root === 'settings') {
      /* Practice isolation: truck edits during Practice Mode land on the
         practice truck, never real settings. */
      if (practiceState.active && parts[0] === 'truck') {
        applyPath(truckProfile(), parts.slice(1), value);
        savePractice();
        return;
      }
      applyPath(settings, parts, value);
      saveSettings();
      return;
    }
    if (root === 'shift') {
      applyPath(shift, parts, value);
      saveShift();
      return;
    }
    if (root === 'stop') {
      var id = parts.shift();
      var s = getStop(id);
      if (!s) return;
      applyPath(s, parts, value);
      saveShift();
      return;
    }
  }

  function applyPath(obj, parts, value) {
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      if (cur[parts[i]] === null || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }

  /* Fields that change what is drawn elsewhere on the screen. */
  var RERENDER_ON_CHANGE = [
    '.pkg', '.service', '.amountDue', '.reviewStatus', '.expectedHome',
    '.plannedEta', '.title', '.name',
    'shift.startRouteCustomerId', 'shift.startRouteEta', 'shift.driverName',
    'shift.calcCount', 'shift.calcOperatorTotal', 'settings.zelleRecipient',
    '.result.amountCollected', '.result.tipAmount', '.result.conversationTopic',
    '.flow.mapsArrival'
  ];

  function shouldRerender(path) {
    return RERENDER_ON_CHANGE.some(function (p) {
      return p.charAt(0) === '.' ? path.indexOf(p) === path.length - p.length : path === p;
    });
  }

  /* Some action-bar buttons unlock only once a text field has content (the
     "not asked" reason, for example). Rebuild just the bar so the button
     enables as the driver types, without redrawing the field they are in. */
  function refreshActionBar() {
    var fn = Screens[route.name];
    if (!fn) return;
    var view;
    try { view = fn(route.id, route.extra); } catch (e) { return; }
    var bar = el('actionbar');
    if (!view || !view.actionbar) return;
    if (bar.innerHTML !== view.actionbar) bar.innerHTML = view.actionbar;
  }

  /* Live-updating message previews without stealing focus from the input. */
  function softRefresh() {
    refreshActionBar();
    var block = el('msgBlock');
    if (!block) return;
    if (route.name === 'startroute') {
      var firstStop = getStop(shift.startRouteCustomerId) || shift.stops[0] || null;
      block.textContent = SOP.MESSAGES.startingRoute({
        driver: shift.driverName || '[NAME]',
        customer: (firstStop ? firstStop.name : shift.startRouteCustomerName) || '[CUSTOMER]',
        eta: fmtTime12(shift.startRouteEta) || '[TIME]'
      });
    } else if (route.name === 'endroute') {
      block.textContent = buildRouteCompleteMessage();
    } else if (route.name === 'stop') {
      var s = getStop(route.id);
      if (s && s.flow.step === 'complete') block.textContent = buildCompleteMessage(s);
    } else if (route.name === 'operator') {
      var activeStop = nextPendingStop();
      block.textContent = SOP.MESSAGES.helpReload({
        driver: shift.driverName || '[NAME]',
        location: (activeStop && (activeStop.address || activeStop.name)) || '[LOCATION]',
        issue: shift.helpIssue || '[SHORT DESCRIPTION]',
        decision: shift.helpDecision || '[WHAT IS NEEDED]'
      });
    }
  }

  document.addEventListener('input', function (e) {
    var t = e.target;
    /* Saved on every keystroke, and deliberately WITHOUT a re-render — the
       input must not be replaced while a thumb is on the number pad. */
    var draftKey = t.getAttribute && t.getAttribute('data-loaddraft');
    if (draftKey) { setLoadDraft(draftKey, t.value); return; }
    var bind = t.getAttribute && t.getAttribute('data-bind');
    if (!bind) return;
    setByPath(bind, t.value);

    /* Reference search: update ONLY the results container so the input
       element is never replaced - held backspace, cursor position, and
       selection all behave natively. */
    if (bind === 'shift.refQuery') {
      var box2 = el('refResults');
      if (box2) box2.innerHTML = refResultsHtml(String(shift.refQuery || '').trim());
      return;
    }

    softRefresh();
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    var bind = t.getAttribute && t.getAttribute('data-bind');
    if (!bind) return;
    setByPath(bind, t.value);
    /* v4.6: iOS fires `change` from a time input while the wheel picker is
       still open. A full render would replace the input and snap the picker
       shut mid-scroll — so time inputs that still have focus only soft-
       refresh; the full render happens on blur below. */
    if (t.type === 'time' && document.activeElement === t) { softRefresh(); return; }
    if (shouldRerender(bind) || t.tagName === 'SELECT') render();
    else softRefresh();
  });

  document.addEventListener('blur', function (e) {
    var t = e.target;
    var bind = t.getAttribute && t.getAttribute('data-bind');
    if (!bind || t.type !== 'time') return;
    if (shouldRerender(bind)) render();
  }, true);

  /* =============================================================
     Actions
     ============================================================= */

  var Actions = {

    /* ---- 5.0C shared data ---- */
    'shared-sync': function () {
      if (!window.HSF || !HSF.shared) { toast('Shared data is not loaded'); return; }
      toast('Checking for your assigned route…');
      HSF.shared.sync({ manual: true }).then(function () { render(); });
    },
    /* THE ONE NORMAL WAY TO GET A ROUTE (5.0H.81 Stage A): the same sync the
       app runs by itself on open, return and reconnect, started by a tap from
       the place the driver is looking. Settings' copy is a buried repair. */
    'route-get': function () {
      if (!window.HSF || !HSF.shared) { toast('This phone is not set up yet'); return; }
      render();
      HSF.shared.sync({ manual: true }).then(function () { render(); },
                                              function () { render(); });
    },
    /* Running the day without a route is a real operating mode (the app and
       the paper packet are both official). It is chosen on purpose. */
    'manual-mode': function () {
      shift.manualMode = true;
      saveShift();
      toast('Running today without a route on the phone');
      go('start');
    },
    /* ---- LC1: when he can work ---- */

    'goto-availability': function () { go('availability'); Actions['avail-reload'](); },

    'avail-reload': function () {
      if (!(window.HSF && HSF.shared && HSF.shared.myAvailability)) {
        availState.error = 'This phone is not connected to HSF yet.'; render(); return;
      }
      availState.loading = true; availState.error = null; render();
      HSF.shared.myAvailability().then(function (r) {
        availState.loading = false;
        if (r && r.ok && r.data) {
          availState.loaded = true;
          availState.days = r.data.days || [];
          availState.today = r.data.today || null;
          availState.assumed = r.data.assumed_hours || null;
          availState.error = null;
        } else {
          availState.error = (r && r.offline) ? 'No signal right now.'
            : ((r && r.message) || 'HSF did not answer.');
        }
        render();
      }, function () {
        availState.loading = false; availState.error = 'No signal right now.'; render();
      });
    },

    'avail-open': function (d) {
      var date = d && d.date;
      var day = availState.days.filter(function (x) { return x.date === date; })[0] || null;
      availState.open = date;
      availState.draft = availDraftFor(day);
      availState.said = null;
      render();
    },
    'avail-close': function () { availState.open = null; availState.draft = null; render(); },

    'avail-pick': function (d) {
      if (!availState.draft) return;
      availState.draft.answer = d && d.v;
      /* A NO CARRIES NO HOURS. Clearing them here means the screen never shows
         him a window underneath an answer that withdraws it. */
      if (availState.draft.answer === 'NO') {
        availState.draft.start = ''; availState.draft.end = ''; availState.draft.hard = false;
      }
      render();
    },
    'avail-hard': function () {
      if (!availState.draft) return;
      availState.draft.hard = !availState.draft.hard;
      render();
    },

    'avail-send': function (data) {
      var date = data && data.date;
      var d = availState.draft;
      if (!d || !d.answer) { toast('Pick an answer first'); return; }
      if (!(window.HSF && HSF.shared && HSF.shared.saveMyAvailability)) {
        toast('This phone is not connected to HSF yet'); return;
      }
      /* Read the fields at the moment he taps, not from a keystroke handler:
         a time picker on iOS does not always fire what a text box would. */
      var startEl = el('availStart'), endEl = el('availEnd'), noteEl = el('availNote');
      var payload = { date: date, answer: d.answer,
        start: d.answer === 'NO' ? null : (startEl ? startEl.value : d.start),
        end: d.answer === 'NO' ? null : (endEl ? endEl.value : d.end),
        endIsHard: d.answer === 'NO' ? false : !!d.hard,
        note: noteEl ? noteEl.value : d.note };

      availState.loading = true; render();
      HSF.shared.saveMyAvailability(payload).then(function (r) {
        availState.loading = false;
        if (r && r.ok && r.data) {
          availState.open = null; availState.draft = null;
          /* HSF'S OWN SENTENCE BACK, not a cheerful "Saved". If his hours cannot
             get a truck home by seven, this is where he finds that out. */
          availState.said = r.data.hours ||
            (r.data.commitment_changed
              ? 'Recorded. HSF knows you are no longer working that day.'
              : 'Recorded. Thanks for telling us.');
          Actions['avail-reload']();
        } else {
          availState.error = (r && r.offline) ? 'No signal — your answer did not go through.'
            : ((r && r.message) || 'HSF did not take that answer.');
          render();
        }
      }, function () {
        availState.loading = false;
        availState.error = 'No signal — your answer did not go through.';
        render();
      });
    },

    'shared-accept': function () { if (window.HSF && HSF.shared) HSF.shared.acceptPending(); },
    'shared-dismiss': function () { if (window.HSF && HSF.shared) HSF.shared.dismissPending(); },
    'shared-recover': function () { if (window.HSF && HSF.shared) HSF.shared.recover(); },
    'shared-recover-dismiss': function () { if (window.HSF && HSF.shared) HSF.shared.dismissRecovery(); },

    /* 5.0H.58 — CHOOSING A NAME PAIRS THE PHONE. The dropdown reports through
       its own `change` listener in driver-shared.mjs, not through this table,
       because a <select> is not a click. What is left here is the one recovery
       action for a name the list does not have, and the way out of a wrong
       choice. `shared-pick-name` is kept so a phone still running the previous
       cached page — the type-ahead, whose buttons carry that action — is not
       dead in the hand of somebody at the barn until the update reaches it. */
    'shared-pick-name': function (d) {
      if (window.HSF && HSF.shared && HSF.shared.pairAs) HSF.shared.pairAs(d.driver);
    },
    'shared-clear-name': function () { if (window.HSF && HSF.shared) HSF.shared.clearName(); },
    'shared-ask-to-be-added': function () { if (window.HSF && HSF.shared) HSF.shared.askToBeAdded(); },
    'shared-request-access': function () { if (window.HSF && HSF.shared) HSF.shared.requestAccess(); },
    'shared-check-request': function () { if (window.HSF && HSF.shared) HSF.shared.checkRequest(); },
    'shared-cancel-request': function () { if (window.HSF && HSF.shared) HSF.shared.cancelRequest(); },
    'shared-reconnect': function () { if (window.HSF && HSF.shared) HSF.shared.reconnect(); },

    /* 5.0H.13 Gate 1 — the truck the Operator actually plans with. */
    'shared-truck-edit': function () {
      if (window.HSF && HSF.shared) { HSF.shared.openTruck(); render(); }
    },
    'shared-truck-cancel': function () {
      if (window.HSF && HSF.shared) { HSF.shared.closeTruck(); render(); }
    },
    /* GATE 3 (5.0H.16): correct a mixed order LINE BY LINE, from the stop the
       driver is standing at. */
    'stop-correct-items': function (d) {
      if (!window.HSF || !HSF.shared) return;
      var s = d.stop ? getStop(d.stop) : nextPendingStop();
      if (!s) { toast('No stop to correct'); return; }
      HSF.shared.openCorrection(s);
    },
    'corr-cancel': function () { if (window.HSF && HSF.shared) HSF.shared.closeCorrection(); },
    'corr-add': function () { if (window.HSF && HSF.shared) HSF.shared.correctionAddLine(); },
    'corr-remove': function (d) {
      if (window.HSF && HSF.shared) HSF.shared.correctionRemoveLine(Number(d.index));
    },
    'corr-save': function () {
      if (!window.HSF || !HSF.shared) return;
      var c = HSF.shared.correctionState();
      if (!c) return;
      Array.prototype.forEach.call(document.querySelectorAll('[data-corr]'), function (el) {
        var i = Number(el.getAttribute('data-index'));
        var f = el.getAttribute('data-corr');
        if (f === 'reason') { c.reason = el.value; return; }
        HSF.shared.correctionSetLine(i, f, el.value);
      });
      HSF.shared.submitCorrection().then(function () { render(); });
    },

    /* GATE 5 (5.0H.16): the same-day checklist, and the gate on leaving. */
    'rdy-confirm': function (d) {
      if (!window.HSF || !HSF.shared) return;
      HSF.shared.confirmReadiness(d.item, { date: d.date, routeId: d.route })
        .then(function () { render(); });
    },
    'rdy-problem': function (d) {
      if (!window.HSF || !HSF.shared) return;
      openModal({
        title: 'What is the problem?',
        bodyHtml: '<label class="field"><span>Tell the Operator what is wrong</span>' +
          '<input type="text" id="rdyProblemNote" placeholder="Flat tyre on the barrow"></label>',
        confirmLabel: 'TELL THE OPERATOR',
        onConfirm: function () {
          var note = (el('rdyProblemNote') || {}).value || '';
          closeModal();
          /* The phase travels with the button (DP1): a PROBLEM on the return list was sent as a
             departure item, which the server rejects as unknown, so it never reached the office. */
          HSF.shared.confirmReadiness(d.item, { date: d.date, state: 'PROBLEM', note: note,
            phase: d.phase === 'RETURN' ? 'RETURN' : 'DEPARTURE', routeId: d.route })
            .then(function () { render(); });
        }
      });
    },
    /* No screen draws this any more (DP1): kept so an old link or a stale render records the same
       one departure GO records, never a second kind. */
    'rdy-leave': function () { departNow(function () { render(); }); },
    /* One tick on the one list (DP1): confirm it, or take it back. */
    'rdy-toggle': function (d) {
      if (!window.HSF || !HSF.shared) return;
      var rd = readinessData();
      var item = rd && (rd.items || []).filter(function (i) { return i.key === d.key; })[0];
      var on = !!item && departureAnswered(item) && item.state !== 'PROBLEM';
      HSF.shared.confirmReadiness(d.key, { date: d.date, routeId: d.route, state: on ? 'PENDING' : 'CONFIRMED' })
        .then(function () { render(); });
    },
    'depart-open-checklist': function () {
      closeModal();
      Actions['goto-readiness']();
    },
    /* Offered for any outstanding list (OS1 owner rule: departure is always recordable). */
    'rdy-leave-anyway': function (d) {
      if (!window.HSF || !HSF.shared) return;
      openModal({
        title: 'Leave without it?',
        bodyHtml: (d.missing
            ? '<p><strong>Not confirmed: ' + esc(d.missing) + '.</strong></p>' : '') +
          '<p>If you are leaving now, HSF records the time you left and what was still missing. ' +
          'The office sees both.</p>',
        confirmLabel: 'LEAVE ANYWAY',
        cancelLabel: 'STAY AND FIX IT',
        onConfirm: function () {
          closeModal();
          HSF.shared.leaveBarn({ routeId: d.route, date: d.date, leavingAnyway: true })
            .then(function () { render(); });
        }
      });
    },
    'rdy-return': function (d) {
      if (!window.HSF || !HSF.shared) return;
      HSF.shared.confirmReadiness(d.item, { date: d.date, phase: 'RETURN', routeId: d.route })
        .then(function () { render(); });
    },

    'shared-truck-save': function () {
      if (!window.HSF || !HSF.shared) return;
      var payload = {};
      Array.prototype.forEach.call(document.querySelectorAll('.tkfield'), function (el) {
        var k = el.getAttribute('data-tk');
        var val = String(el.value == null ? '' : el.value).trim();
        payload[k] = val === '' ? null : val;
      });
      HSF.shared.saveTruck(payload).then(function () { render(); });
    },
    'noop': function () { /* a control that reports its own changes */ },
    'shared-unpair': function () {
      openModal({
        title: 'Unpair this phone?',
        bodyHtml: '<p>The route already downloaded stays on the phone. To use it again, ' +
          'choose your name on the setup screen.</p>',
        confirmLabel: 'Unpair', danger: true,
        onConfirm: function () {
          /* A phone that has never recorded what its driver brings still remembers WHOSE phone it
             was, so the next driver is asked. */
          try { if (!gearRead() && gearDriverId()) gearWrite({ driver: gearDriverId(), items: {}, on: '', for: '', setup: false }); } catch (e) { /* fine */ }
          if (window.HSF && HSF.shared) HSF.shared.unpair(); closeModal(); render();
        }
      });
    },

    'goto-home': function () { go('home'); },
    'goto-setup': function () { go('setup'); },
    'goto-mydata': function () { go('mydata'); },
    /* OPENING THE CHECKLIST IS NOT STARTING WORK (5.0H.58, Phase 3).
     *
     * This handler used to stamp `shift.startedAt` before navigating. The
     * owner opened the app on his own phone, tapped in to look at the
     * checklist, and from then on the app described him as working: no route,
     * no truck, no barn, no customer, and a shift line with his name on it.
     *
     * A screen opening is navigation. Work starts at LEAVE THE BARN, which is
     * a server call that checks the route, the day, the version, the truck and
     * the readiness list before it writes anything — see
     * functions/api/driver/readiness.js and functions/_lib/work-state.mjs. */
    'goto-start': function () { go('start'); },
    'goto-startroute': function () { go('startroute'); },
    'goto-stops': function () { go('stops'); },
    'goto-unresolved': function () { go('unresolved'); },

    /* THE THREE QUESTIONS, ONE AT A TIME (5.0H.62, Phase 4).
       Only what a person can truthfully answer days later. Never the service
       time, the completion time, the count timing, the route order or the
       review outcome — he does not know those, and neither does anybody. */
    'closeout-open': function (d) {
      var u = unresolvedDays.list.filter(function (x) { return x.route_stop_id === d.id; })[0];
      if (!u) return;
      openModal({
        title: 'Did ' + (u.customer_name || 'this customer') + ' get the wood?',
        bodyHtml:
          '<p class="small muted">' + esc(prettyDay(u.route_date)) + ' · ' +
            esc(u.address || '') + '</p>' +
          '<div class="btn-col">' +
            btn('YES — THEY GOT IT', 'closeout-delivered', 'btn--primary', { id: d.id, v: 'YES' }) +
            btn('NO — THEY DID NOT', 'closeout-delivered', 'btn--dark', { id: d.id, v: 'NO' }) +
            btn('I DON\u2019T REMEMBER', 'closeout-delivered', 'btn--ghost', { id: d.id, v: 'UNKNOWN' }) +
          '</div>',
        single: true, cancelLabel: 'Not now',
        onCancel: function () { closeModal(); }
      });
    },

    'closeout-delivered': function (d) {
      closeModal();
      if (d.v !== 'YES') { submitCloseout(d.id, d.v, null); return; }
      var u = unresolvedDays.list.filter(function (x) { return x.route_stop_id === d.id; })[0];
      openModal({
        title: 'How did ' + ((u && u.customer_name) || 'they') + ' pay?',
        bodyHtml:
          '<div class="btn-col">' +
            ['CASH', 'CHECK', 'VENMO', 'ZELLE'].map(function (m) {
              return btn(m, 'closeout-paid', 'btn--primary', { id: d.id, v: m });
            }).join('') +
            btn('THEY DID NOT PAY', 'closeout-paid', 'btn--dark', { id: d.id, v: 'UNPAID' }) +
            btn('I DON\u2019T REMEMBER', 'closeout-paid', 'btn--ghost', { id: d.id, v: 'UNKNOWN' }) +
          '</div>',
        single: true, cancelLabel: 'Not now',
        onCancel: function () { closeModal(); }
      });
    },

    'closeout-paid': function (d) {
      closeModal();
      submitCloseout(d.id, 'YES', d.v);
    },
    /* A PERSON CAN ALWAYS STOP BEING LOCATED. No confirmation, no friction.
       It lives in Settings rather than on the route screen (5.0H.51, Part 19):
       sharing starts and stops with the work, so turning it off is a privacy
       decision, not one of the day's next actions. */
    'loc-stop': function () {
      endLocationSharing('DRIVER_STOPPED');
      toast('Location sharing off');
    },
    /* TURN ON ALERTS (driver-push-1). One tap: the phone's own Allow prompt, then HSF has this phone. The request
       is made inside this tap, because iOS shows its prompt only for one. */
    'alerts-on': function () {
      if (!(window.HSF && HSF.shared && HSF.shared.alertsTurnOn)) return;
      var p = HSF.shared.alertsTurnOn();
      render();
      Promise.resolve(p).then(function (r) {
        if (r && r.ok) toast('Alerts are on');
        render();
      }, function () { render(); });
    },
    'alerts-test': function () {
      if (!(window.HSF && HSF.shared && HSF.shared.alertsTest)) return;
      toast('Sending a test alert…');
      HSF.shared.alertsTest().then(function (r) { toast(r && r.says ? r.says : 'Sent.'); });
    },

    'loc-restart': function () {
      var st = null;
      try { st = HSF.shared.locationState(); } catch (e) { st = null; }
      var off = st && st.turned_off;
      if (!off || !(window.HSF && HSF.shared && HSF.shared.startLocationSharing)) return;
      HSF.shared.startLocationSharing({ routeId: off.route_id, date: off.date, startedBy: 'DRIVER_STARTED' })
        .then(function (res) {
          toast(res && res.ok ? 'Location sharing on' : ((res && res.why) || 'Location sharing could not start'));
          render();
        }, function () { toast('Location sharing could not start'); });
    },

    /* THE ONLY LOCATION BUTTON ON THE ROUTE SCREEN, and it appears only when
       the phone actually needs it: permission is off and the route is running.
       Asking the browser again is what re-opens the prompt. */
    'loc-enable': function () {
      try {
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            function () {
              if (window.HSF && HSF.shared && HSF.shared.startLocationSharing) {
                HSF.shared.startLocationSharing({});
              }
              render();
            },
            function () {
              toast('Location is still blocked. Turn it on in your phone settings for this site.');
              render();
            },
            { enableHighAccuracy: true, timeout: 15000 });
        }
      } catch (e) { toast('This phone cannot share location'); }
    },

    'loc-retry': function () {
      try {
        if (window.HSF && HSF.shared && HSF.shared.flushLocation) HSF.shared.flushLocation();
      } catch (e) { /* the route continues either way */ }
      render();
    },

    /* THE PHYSICAL RETURN, CONFIRMED BY SOMEBODY WHO IS THERE (5.0H.66).

       This is the fact that used to be produced by tapping "End route". It is
       now its own action, on the closeout screen, worded so that tapping it
       from the last customer's driveway would be a lie rather than an accident.

       GPS IS NOT CONSULTED. It could corroborate this and it can never replace
       it: a business fact about where HSF's wood and HSF's cash ended up is a
       statement a person makes. */
    'confirm-return-barn': function () {
      recordReturn('BARN', '');
    },
    'confirm-return-handoff': function () {
      var suggested = (shift.returningTo || '').trim();
      openModal({
        title: 'Where did you hand off?',
        bodyHtml:
          '<p>Not the barn — so where is the extra wood, the equipment and the cash?</p>' +
          field('Hand-off location', textInput('shift.returnLabel', shift.returnLabel || suggested,
            { placeholder: 'e.g. Colby\u2019s driveway' }),
            'Somebody has to be able to find it on Monday.'),
        confirmLabel: 'Confirm hand-off',
        onConfirm: function () {
          var where = (shift.returnLabel || suggested || '').trim();
          if (!where) { toast('Say where you handed off'); return; }
          closeModal();
          recordReturn('HANDOFF', where);
        }
      });
    },
    'undo-return': function () {
      shift.returnConfirmedAt = null;
      shift.returnKind = '';
      saveShift();
      /* The load event and any server record stay exactly as they were. This
         corrects what the phone will send next, not history. */
      toast('Return cleared — confirm it again when you are there');
      render();
    },

    /* FINISH DAY (5.0H.66). Local first, verified, then queued. */
    'finish-day': function () {
      /* The same list the screen shows, never a second one (DP1). */
      var blockers = finishBlockers();
      if (blockers.length) {
        toast(blockers[0]);
        var list = el('finishBlockers');
        if (list && list.scrollIntoView) list.scrollIntoView({ block: 'center' });
        return;
      }
      var open = unresolvedStops();
      var legacy = legacyEndDone();
      var money = handoffFrom(['CASH_CHECKS'], legacy && shift.endChecklist.cash);
      var property = handoffFrom(['HSF_SHIRT', 'MOISTURE_METER', 'EXTRA_WOOD'],
        legacy && shift.endChecklist.shirt && shift.endChecklist.gear && shift.endChecklist.wood);

      var settled = shift.stops.length - open.length;
      var api = (window.HSF && HSF.shared && HSF.shared.closeDay) ? HSF.shared.closeDay : null;
      if (!api) {
        /* No shared layer at all — a hand-run day. The close is still real and
           still local; there is simply nothing to send it to. */
        shift.endedAt = new Date().toISOString();
        saveShift();
        endLocationSharing('DAY_CLOSED');
        toast('Day closed');
        render();
        return;
      }

      api({
        routeId: sharedRouteId(),
        returnKind: shift.returnKind || 'NOT_RECORDED',
        returnAt: shift.returnConfirmedAt,
        returnLabel: shift.returnLabel || '',
        /* WHAT THE DRIVER ACTUALLY ANSWERED, not a default. The cash line and the property
           lines are separate questions on the return list and are reported separately; a
           PROBLEM travels as an EXCEPTION with the driver's own words (DP1). */
        moneyHandoff: money.state,
        moneyNote: money.note,
        propertyHandoff: property.state,
        propertyNote: property.note,
        stopsTotal: shift.stops.length,
        stopsSettled: settled
      }).then(function (res) {
        if (!res || !res.ok) {
          /* THE DAY IS NOT CLOSED AND THE DRIVER IS TOLD SO. */
          openModal({
            title: 'The day is NOT closed',
            bodyHtml: '<div class="note note--danger">' +
              esc((res && res.says) || 'This phone could not save the closeout.') + '</div>' +
              '<p>Nothing was lost. Try again, and tell the Operator if it keeps failing.</p>',
            confirmLabel: 'OK'
          });
          return;
        }
        shift.endedAt = res.record.closed_at;
        saveShift();
        /* LOCATION SHARING ENDS ON THE CLOSE, not on copying a message. */
        endLocationSharing('DAY_CLOSED');
        toast(res.synced ? 'Day closed' : 'Day closed on this phone');
        render();
      });
    },

    'goto-endroute': function () {
      /* NAVIGATION. NOTHING ELSE. (5.0H.66)

         This used to set the final load's `returnedAt` to the current instant
         and emit RETURNED_TO_BARN — from a tap that only ever meant "show me
         the closeout screen". A driver standing in the last customer's driveway
         wondering what was left recorded a physical arrival at a barn eleven
         miles away, and the learning layer paid a shift against it.

         The return is confirmed on the next screen, by somebody who is actually
         there. See `confirm-return`. */
      go('endroute');
    },
    'goto-reference': function () { go('reference'); },
    'goto-operator': function () { go('operator'); },
    'goto-calculator': function () { go('calculator'); },
    'goto-resources': function () { go('resources'); },
    'goto-offlinetest': function () { go('offlinetest'); },
    'goto-checkapp': function () { go('checkapp'); },
    'goto-bootdiag': function () { go('bootdiag'); },
    'goto-loadcheck': function () { go('loadcheck'); },
    /* GATE 5 (5.0H.18): the screens those four handlers never had. */
    'goto-readiness': function () {
      if (window.HSF && HSF.shared && HSF.shared.loadReadiness) {
        HSF.shared.loadReadiness(readinessDate());
      }
      go('readiness');
    },
    'goto-return': function () {
      if (window.HSF && HSF.shared && HSF.shared.loadReadiness) {
        HSF.shared.loadReadiness(readinessDate());
      }
      go('readiness/return');
    },
    'rdy-refresh': function () {
      if (window.HSF && HSF.shared && HSF.shared.loadReadiness) {
        HSF.shared.loadReadiness(readinessDate());
      }
      render();
    },

    /* THE LOADS (5.0H.18, Gate 4). Every one of these writes locally FIRST and
       then tells the server, because the barn has no signal and a truck does
       not wait for a POST. The server deduplicates on a write key derived from
       the route, the load and the event, so a replay is the same event. */
    'goto-load': function (d) {
      /* ONE CUSTOMER AT A TIME (5.0H.60, Phase 2). Starting the next load is
         the OTHER half of what happened on 5 September: he went back to the
         barn and loaded again with the first customer still open. */
      var openBeforeLoad = openStopOtherThan(null);
      if (openBeforeLoad && !practiceState.active) {
        askAboutTheOpenCustomer(openBeforeLoad, 'the next load',
          function () { Actions['goto-load-anyway'](d); });
        return;
      }
      Actions['goto-load-anyway'](d);
    },

    /* The same thing, once the question has been answered. Kept separate so
       the guard above cannot be bypassed by a stray caller. */
    'goto-load-anyway': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      if (!st.startedAt) {
        st.startedAt = new Date().toISOString();
        saveShift();
        sharedLoadEvent(n, 'LOAD_STARTED');
      }
      go('load/' + n);
    },
    /* WOOD ON THE TRUCK THAT NOBODY IS OWED (5.0H.57, Part 18).
     *
     * The software works out spare wood by itself in every case it can: a
     * customer cancels, an order shrinks, a stop moves to another driver — the
     * wood is still in the bed and the app knows it. There is exactly one case
     * no event implies, and it is the one the owner described: somebody throws
     * an extra third of a Junior on because there is room.
     *
     * SO IT IS ASKED ONCE, OPTIONALLY, AND NEVER AGAIN. It is not a question on
     * the way out of the barn and it is not on the critical path — the button
     * says NO on nobody's behalf, because "no extra" and "nobody said" are
     * different facts and only one of them is true by default. Leaving it
     * untouched means UNKNOWN, which is what it honestly is.
     *
     * Four amounts, because a driver eyeballing a truck bed is not measuring
     * it, and offering a number box would invite a precision nobody has. */
    'extra-wood': function (d) {
      var n = Math.max(1, parseInt(d && d.load, 10) || activeLoad());
      var je = Number(d && d.je);
      if (!isFinite(je) || je < 0) return;
      var st = loadState(n);
      st.extraWoodJe = je;
      st.extraWoodAt = new Date().toISOString();
      saveShift();
      /* Recorded as its own load event, so the Operator's inventory can tell
         wood somebody deliberately loaded from wood that fell spare. */
      sharedLoadEvent(n, 'EXTRA_WOOD_ABOARD',
        je === 0 ? 'Driver says nothing spare' : 'Driver says about ' + je + ' JE spare', je);
      toast(je === 0 ? 'Recorded: nothing spare' : 'Recorded: about ' + je + ' Junior spare');
      render();
    },

    'truck-full-open': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      st.truckFullOpen = true; st.truckFullPicks = {}; st.truckFullCause = 'SPACE_LIMITED';
      saveShift(); render();
    },
    'truck-full-cancel': function (d) {
      var st = loadState(Math.max(1, parseInt(d && d.id, 10) || activeLoad()));
      st.truckFullOpen = false; st.truckFullPicks = {};
      saveShift(); render();
    },
    'truck-full-pick': function (d) {
      var st = loadState(Number(d.load) || 1);
      if (!st.truckFullPicks) st.truckFullPicks = {};
      st.truckFullPicks[d.id] = !st.truckFullPicks[d.id];
      saveShift(); render();
    },
    'truck-full-cause': function (d) {
      var st = loadState(Number(d.load) || 1);
      st.truckFullCause = d.id === 'OTHER' ? 'OTHER' : 'SPACE_LIMITED';
      saveShift(); render();
    },
    'truck-full-send': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      if (!truckFullReady(st)) return;
      var left = Object.keys(st.truckFullPicks).filter(function (k) { return st.truckFullPicks[k]; });
      /* Queued locally first (driver-shared persists it), so a barn with no
         signal loses nothing; the route updates when the report lands. */
      sharedLoadEvent(n, 'LOAD_DID_NOT_FIT', st.truckFullCause === 'OTHER' ? 'Driver: something else' : '',
        undefined, undefined, { leftBehind: left, cause: st.truckFullCause || 'SPACE_LIMITED' });
      st.truckFullSentAt = new Date().toISOString();
      st.truckFullLeft = left;
      /* Which route the report was about: while this is still the route on the
         phone, the screen must not keep saying the load fits. */
      st.truckFullVersion = routeShape().version == null ? null : String(routeShape().version);
      st.truckFullOpen = false;
      saveShift();
      toast('Sent. Your route updates as soon as there is signal.');
      render();
    },
    'load-confirm': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      if (st.confirmedAt) { render(); return; }
      st.confirmedAt = new Date().toISOString();
      /* THE BARN COUNT IS EVIDENCE (5.0H.81F). On a COUNT load, what was counted
         and when counting began and ended. Nothing is sent when nothing was
         counted: an empty counter is not a count of zero. */
      var bevC = barnEventFor(n);
      if (bevC && bevC.count === 'COUNT') {
        st.countedPieces = barnCountTotal(n);
        st.countCompletedAt = st.confirmedAt;
      }
      saveShift();
      if (bevC && bevC.count === 'COUNT' && st.countedPieces > 0) {
        sharedLoadEvent(n, 'LOAD_COUNTED', '', undefined, { counted: st.countedPieces,
          startedAt: st.countStartedAt || null, completedAt: st.countCompletedAt });
      }
      sharedLoadEvent(n, 'LOAD_CONFIRMED');
      toast(bevC ? 'Load ' + n + ' ready' : 'Load ' + n + ' confirmed');
      render();
    },
    'load-left-barn': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      /* The first GO of the day is the departure (DP1). A later load's GO is a reload leaving,
         which is load timing, not a second departure. */
      var first = true;
      for (var i = 1; i <= loadCount(); i++) { if (i !== n && loadState(i).leftBarnAt) first = false; }
      if (first && !st.leftBarnAt && routeDayAhead()) { toast(notYetWords()); render(); return; }
      if (!st.leftBarnAt) {
        st.leftBarnAt = new Date().toISOString();
        if (first) {
          shift.startRouteSent = true;
          markShiftStarted();
        }
        saveShift();
        sharedLoadEvent(n, 'LEFT_BARN');
      }
      if (first) departNow(function () { go('stops'); });
      else go('stops');
    },
    /* Back at the barn between loads. Recorded against the load that just
       ENDED, because that is the segment whose time it measures. */
    'load-returned': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      if (!st.returnedAt) {
        st.returnedAt = new Date().toISOString();
        saveShift();
        sharedLoadEvent(n, 'RETURNED_TO_BARN');
      }
      Actions['goto-load']({ id: n + 1 });
    },
    'quick-clear': function () {
      shift.quickCount = { loads: [], adj: 0 };
      saveShift();
      toast('Counter cleared');
      render();
    },
    'exit-preview': function () { exitPreview(); },

    'loadcheck-save': function () {
      if (!shift.loadCheck) shift.loadCheck = { loads: [], adj: 0, reported: false, skipped: false };
      shift.loadCheck.skipped = false;
      shift.loadCheck.countedAt = new Date().toISOString();
      saveShift();
      /* Reporting it is Tier 2: if the network is down or the backend refuses,
         the count stays on the phone and the driver carries on. */
      try {
        sharedMirror('LOAD_CHECK', nextPendingStop(), {
          counted_pieces: loadCheckTotal(),
          planned_pieces: plannedPiecesNeeded(),
          basis: 'DRIVER_COUNTED'
        });
      } catch (e) { /* never blocks the route */ }
      toast('Load count saved on this phone');
      go('start');
    },

    'loadcheck-skip': function () {
      if (!shift.loadCheck) shift.loadCheck = { loads: [], adj: 0, reported: false, skipped: false };
      shift.loadCheck.skipped = true;
      saveShift();
      toast('Skipped — nothing about your route changes');
      go('start');
    },
    'boot-repair': function () { repairAndReload(); },
    'copy-bootdiag': function () {
      var text = bootDiagText();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { toast('Diagnostics copied'); },
            function () { openSheet('Boot diagnostics', '<pre class="small" style="white-space:pre-wrap">' + esc(text) + '</pre>'); });
          return;
        }
      } catch (e) { /* fall through to showing it */ }
      openSheet('Boot diagnostics', '<pre class="small" style="white-space:pre-wrap">' + esc(text) + '</pre>');
    },
    'goto-stop': function (d) {
      /* ONE CUSTOMER AT A TIME (5.0H.60, Phase 2). Opening a different customer
         while one is under way is the exact move that lost a Saturday. */
      var openElsewhere = openStopOtherThan(d.id);
      if (openElsewhere && !practiceState.active) {
        askAboutTheOpenCustomer(openElsewhere,
          'the next customer',
          function () { go('stop/' + d.id); });
        return;
      }
      /* v4.6: an unconfigured stop routes back to its card until the
         essential choices are made — the wizard never runs on unknowns. */
      var s = getStop(d.id);
      if (s && s.status === 'PENDING' && stopIncomplete(s).length) {
        toast('Finish the stop card first: ' + stopIncomplete(s).join(', '));
        go('stopedit/' + d.id);
        return;
      }
      go('stop/' + d.id);
    },
    'movedon-reason': function (d) { closeModal(); recordMovedOn(d.id, d.v); },
    'goto-stopedit': function (d) { go('stopedit/' + d.id); },

    /* ---- Practice Mode ---- */

    'goto-practice': function () {
      practiceState.active = true;
      practiceState.shift = normalizeShiftObj(practiceState.shift || newShift());
      shift = practiceState.shift;
      savePractice();
      go('practice');
    },

    'goto-practicehub': function () { go('practice'); },

    'practice-exit': function () {
      practiceState.active = false;
      savePractice();
      shift = realShift;
      go('home');
    },

    'practice-reset': function () {
      openModal({
        title: 'Reset practice progress?',
        bodyHtml: '<p>Clears every practice scenario and result. Real route data and settings are not touched.</p>',
        confirmLabel: 'Reset practice',
        onConfirm: function () {
          practiceState = { active: true, scenario: null, shift: newShift(), results: {} };
          shift = practiceState.shift;
          savePractice();
          closeModal();
          go('practice');
        }
      });
    },

    'practice-start': function (d) {
      var sc = SCENARIOS[d.scenario];
      if (!sc) return;
      if (!gearAll('setup')) { toast('Tick what you bring first'); return; }
      practiceState.outbox = [];
      practiceState.truck = JSON.parse(JSON.stringify(settings.truck));
      var st = sc.build();
      practiceState.scenario = d.scenario;
      /* Set from the scenario table, never from a caller — so the flag that
         unlocks Messages cannot be handed in from outside. */
      practiceState.tutorial = !!TUTORIAL_SCENARIOS[d.scenario];
      practiceState.shift = newShift();
      practiceState.shift.driverName = canonicalDriverName() || 'Practice Driver';
      practiceState.shift.startedAt = Date.now();
      practiceState.shift.startRouteSent = true;
      practiceState.shift.stops = [st];
      shift = practiceState.shift;
      savePractice();
      if (d.scenario === 'truckChange') {
        shift.truckPrevLabel = truckLabel();
        go('truck');
        return;
      }
      go('stop/' + st.id);
    },

    'sim-call': function (d) {
      toast('PRACTICE — no call made. On a route this calls ' + (d.phone || 'the number') + '.');
    },

    'sim-open': function () {
      toast('PRACTICE — nothing opened. On a route this opens the page.');
    },

    'practice-ff-wait': function (d) {
      withStop(d.id, function (s) {
        if (s.flow.waitStartedAt) s.flow.waitStartedAt = Date.now() - 5 * 60 * 1000;
      });
    },

    'zelle-confirm': function (d) {
      withStop(d.id, function (s) { s.result.zelleNameConfirmed = !s.result.zelleNameConfirmed; });
    },

    'prepare-offline': function () {
      toast('Caching…');
      prepareOffline().then(function (state) {
        toast(state.ready ? 'Offline ready' : 'Still missing files — check your signal');
        render();
      });
    },

    'resources-confirmed': function () {
      ['photos', 'reviewqr', 'venmoqr', 'zelle'].forEach(function (k) { shift.startChecklist[k] = true; });
      saveShift();
      toast('Offline resources confirmed');
      go('start');
    },

    /* A tick is a statement, not a commit (owner 2026-10-14): it records what the driver says he
       brings and re-draws, and nothing else moves. */
    'gear-tick': function (d) {
      var ctx = d.ctx === 'night' ? 'night' : 'setup';
      var date = readinessDate();
      var cur = gearTicks(ctx, ctx === 'night' ? date : '');
      if (!(d.key in cur)) return;
      cur[d.key] = !cur[d.key];
      var all = gearItemDefs().every(function (it) { return !!cur[it.id]; });
      var prev = gearRead(), id = gearDriverId();
      var wasSetup = !!(prev && (!prev.driver || String(prev.driver) === id) && prev.setup);
      gearWrite({ driver: id, items: cur, on: gearToday(), 'for': date, setup: ctx === 'night' ? (wasSetup || all) : all });
      render();
      /* Tell HSF the night-before ticks are done, the same way the check tells it (best effort), FOR THE
         DAY THEY ARE ABOUT: Lyle's 7 PM gear card (gear-check.mjs) clears on a receipt for that date. */
      if (ctx === 'night' && all) {
        try { if (window.HSF && HSF.shared && HSF.shared.reportReadiness) HSF.shared.reportReadiness({ date: date }).then(null, function () {}); } catch (e) { /* fine */ }
      }
      /* Keep the thumb where it was: a re-draw drops focus. */
      try {
        var again = document.querySelector('[data-gear="youbring"] input[data-key="' + d.key + '"]');
        if (again && again.focus) again.focus();
      } catch (e) { /* fine */ }
    },

    'recheck-offline': function () {
      checkOfflineReady().then(function () { render(); });
    },

    /* THE SAME VERDICT THE OPERATOR READS, computed by the same function the
       phone already reports with — so a driver who is told he is ready and an
       Operator who is told the same are reading one fact, not two. */
    'run-app-check': function () {
      if (APP_CHECK.running) return;
      APP_CHECK.running = true; APP_CHECK.error = ''; render();
      var done = function (res, err) {
        APP_CHECK.running = false;
        APP_CHECK.result = res || null;
        APP_CHECK.error = err || '';
        APP_CHECK.at = Date.now();
        render();
      };
      try {
        if (!(window.HSF && HSF.shared && HSF.shared.reportReadiness)) {
          return done(null, 'This build cannot check itself.');
        }
        /* No options: the readiness probe reads the phone every time it runs.
           There is no cache to bust and no flag that would make it read
           harder. */
        /* GET THE ROUTE, THEN JUDGE THE PHONE (5.0H.81). The check used to only
           look; a phone with no route was told it was ready. Now it runs the
           one sync first, so "not on this phone yet" is a fact after trying. */
        var syncFirst = (navigator.onLine !== false && HSF.shared.sync)
          ? HSF.shared.sync({ manual: false }).then(null, function () { return null; })
          : Promise.resolve(null);
        syncFirst.then(function () { return HSF.shared.reportReadiness(); }).then(function (res) {
          if (!res) return done(null, 'This phone is not set up yet.');
          done(res, '');
        }, function () { done(null, 'Something went wrong.'); });
      } catch (e) { done(null, 'Something went wrong.'); }
    },

    'finish-setup': function () {
      if (!canonicalDriverName().trim()) { toast('Choose your name first'); return; }
      /* THE TRUCK HSF ALREADY HAS IS AN ANSWER (ported from appstore-web-1, livefix-3-store-3). A paired
         driver whose truck is on file was still told to type its year, make and model into this phone's
         draft before the app would start; App Review stalled on it in the demo. Empty draft fields take
         the server's; anything typed here is kept as typed. */
      if (!truckUsable(settings.truck)) {
        var srv = null;
        try { srv = window.HSF && HSF.shared && HSF.shared.serverTruck ? HSF.shared.serverTruck() : null; } catch (e) { srv = null; }
        if (srv && truckUsable(srv)) {
          if (!settings.truck) settings.truck = {};
          ['year', 'make', 'model'].forEach(function (k) {
            if (!String(settings.truck[k] || '').trim()) settings.truck[k] = String(srv[k]);
          });
          saveSettings();
        }
      }
      if (!truckUsable(settings.truck)) { toast('Enter the truck year, make, and model'); return; }
      if (!gearAll('setup')) { toast('Tick what you bring first'); return; }
      settings.configured = true;
      saveSettings();
      checkPkgRev();
      if (!shift.driverName) { shift.driverName = canonicalDriverName(); saveShift(); }
      go('home');
    },

    /* ---- Operator Settings (PIN-gated) ---- */

    'goto-oplock': function () { go(opUnlocked ? 'opsettings' : 'oplock'); },

    'op-unlock': function () {
      /* Read the field directly - typing then tapping UNLOCK fast must never
         race a stale bound value. */
      var node = document.getElementById('opPinEntry');
      var entry = String((node && node.value) || shift.opPinEntry || '').trim();
      shift.opPinEntry = '';
      saveShift();
      if (entry === String(settings.operatorPin || '3131')) {
        opUnlocked = true;
        go('opsettings');
      } else {
        toast('Wrong PIN');
        render();
      }
    },

    'op-lock': function () { opUnlocked = false; go('setup'); },

    'op-save': function () {
      if (!opUnlocked) { go('oplock'); return; }
      ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].forEach(function (k) {
        var p = settings.packages[k];
        p.count = Math.max(1, parseInt(p.count, 10) || SOP.PACKAGE_DEFAULTS[k].count);
        p.price = parseMoney(p.price) || SOP.PACKAGE_DEFAULTS[k].price;
      });
      saveSettings();
      checkPkgRev();
      toast('Operator settings saved (standards rev ' + (settings.pkgRev || 1) + ')');
      render();
    },

    'op-pin-change': function () {
      if (!opUnlocked) { go('oplock'); return; }
      var pin = String(shift.opPinNew || '').trim();
      shift.opPinNew = '';
      saveShift();
      if (!/^\d{4,8}$/.test(pin)) { toast('PIN must be 4-8 digits'); render(); return; }
      settings.operatorPin = pin;
      saveSettings();
      toast('PIN changed');
      render();
    },

    /* ---- Truck ---- */

    'truck-confirm': function () {
      if (!truckUsable()) { toast('Set up the truck first'); go('truck'); return; }
      shift.truckConfirmed = true;
      shift.truckConfirmedLabel = truckLabel();
      saveShift();
      render();
    },

    'goto-truck': function () {
      shift.truckPrevLabel = shift.truckConfirmedLabel || truckLabel();
      shift.truckChangeReason = '';
      shift.truckChangeImpact = '';
      saveShift();
      go('truck');
    },

    'truck-reason': function (d) {
      shift.truckChangeReason = d.v;
      saveShift();
      render();
    },

    'truck-impact': function (d) {
      shift.truckChangeImpact = d.v;
      saveShift();
      render();
    },

    'truck-change-save': function () {
      if (!truckUsable()) { toast('Enter year, make, and model'); return; }
      if (!shift.truckChangeReason || !shift.truckChangeImpact) { toast('Pick a reason and route impact'); return; }
      if (!practiceState.active) saveSettings();
      var msg = 'TRUCK CHANGE | Driver: ' + (shift.driverName || settings.driverName || '[NAME]') +
        ' | From: ' + (shift.truckPrevLabel || 'No previous truck') +
        ' | To: ' + truckLabel() +
        (truckProfile().maxWeight ? ' (max combined weight ' + truckProfile().maxWeight + ')' : '') +
        ' | Reason: ' + shift.truckChangeReason +
        ' | Route impact: ' + shift.truckChangeImpact;
      obAdd('TRUCK CHANGE', msg, {});
      shift.truckConfirmed = true;
      shift.truckConfirmedLabel = truckLabel();
      saveShift();
      toast('Truck updated — TRUCK CHANGE in Outbox');
      if (practiceState.active && practiceState.scenario === 'truckChange') {
        var st = shift.stops[0] || null;
        if (st) { finishPracticeScenario(st); return; }
      }
      go('start');
    },

    'toggle-start': function (d) {
      /* A `today` item (wheelbarrow, strap) keeps the day it was ticked, so last night's tick is not this morning's. */
      var item = SOP.START_CHECKLIST.filter(function (i) { return i.id === d.key; })[0];
      if (item && item.today) shift.startChecklist[d.key] = localTicked(item) ? false : HSFBusinessDate.today(Date.now());
      else shift.startChecklist[d.key] = !shift.startChecklist[d.key];
      saveShift();
      render();
    },

    'toggle-end': function (d) {
      shift.endChecklist[d.key] = !shift.endChecklist[d.key];
      saveShift();
      render();
    },

    'mark-startroute-sent': function () {
      /* A start notice starts the route, so it needs one, on its day (4.20.14). Tobin's phone was "started"
         on a Thursday with no route at all, and Friday's route arrived already under way. */
      var t0 = routeTruthNow();
      if (!t0.hasRoute && !shift.manualMode) { toast(routeMissingWords(t0)); return; }
      if (routeDayAhead()) { toast(notYetWords()); return; }
      obAdd('STARTING ROUTE', currentMsgText(), {});
      shift.startRouteSent = true;
      markShiftStarted();
      saveShift();
      go('stops');
    },

    /* v4.6: normal barn start — the Operator dispatched the driver in person,
       so no routine start text is created. Remote starts use the start-notice
       screen instead. */
    'start-route-now': function () {
      var t = routeTruthNow();
      if (!t.hasRoute && !shift.manualMode) {
        toast(routeMissingWords(t));
        return;
      }
      if (routeDayAhead()) { toast(notYetWords()); return; }
      shift.startRouteSent = true;
      markShiftStarted();
      saveShift();
      /* DP1: with a reload later, the truck is loaded next and the load's GO is the departure. On
         a one-load day this tap is the truck leaving, and it records it. */
      if (loadCount() > 1 && !loadState(1).leftBarnAt) { Actions['goto-load']({ id: 1 }); return; }
      departNow(function () { go('stops'); });
    },

    'startroute-copy': function () {
      var e = obAdd('STARTING ROUTE', currentMsgText(), {});
      copyText(e.text);
    },
    'startroute-share': function () {
      var e = obAdd('STARTING ROUTE', currentMsgText(), {});
      obShare(e.id);
    },

    'add-stop': function () {
      var s = newStop();
      /* Which route and day this stop was typed for (4.20.14): a route for another day never takes it in. */
      s.localRouteId = sharedRouteId() || '';
      s.addedOnDay = bizToday() || '';
      shift.stops.push(s);
      saveShift();
      go('stopedit/' + s.id);
    },

    'delete-stop': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      openModal({
        title: 'Delete this stop?',
        bodyHtml: '<p>' + esc(s.name || 'This stop') + ' and everything recorded for it will be removed from this phone.</p>',
        confirmLabel: 'Delete stop',
        danger: true,
        onConfirm: function () {
          var i = stopIndex(d.id);
          if (i > -1) shift.stops.splice(i, 1);
          saveShift();
          closeModal();
          go('stops');
        }
      });
    },

    /* ---- flow ---- */

    'start-driving': function (d) {
      if (routeDayAhead() && !shift.startedAt) { toast(notYetWords()); render(); return; }
      withStop(d.id, function (s) {
        /* The button that says the ETA text was sent records it (DP1). */
        if (d.sent && !s.flow.etaTextSent && s.flow.mapsArrival) {
          s.flow.etaTextSent = true;
          sharedMirror('ETA_SENT', s, {
            told_eta: addMinutes(s.flow.mapsArrival, 5), maps_arrival: s.flow.mapsArrival });
        }
        if (!stepGate(s).ok) { toast(stepGate(s).why || 'Send the ETA text first'); return; }
        if (s.flow.mapsArrival) s.plannedEta = addMinutes(s.flow.mapsArrival, 5);
        s.flow.startedDriving = true;
        /* THE SERVER HAS TO KNOW HE IS DRIVING (5.0H.57, Part 4).
         *
         * This flag has existed since the first Driver release and never left
         * the phone. It is the only evidence that a customer has been COMMITTED
         * TO rather than merely scheduled — and without it a mid-day repair is
         * free to hand that customer to somebody else while this driver is
         * already on the road to them.
         *
         * Operational state, not location: no coordinates, nothing about where
         * he is, only which customer he set off toward and when. Mirrored the
         * same guarded way as every other action, so a rehearsal never writes
         * it and a failure here never breaks a delivery. */
        sharedMirror('STARTED_DRIVING', s, { at: nowHHMM() });
        s.flow.step = 'parked';
      });
    },

    'flow-park': function (d) {
      withStop(d.id, function (s) {
        s.flow.parked = true;
        sharedMirror('PARKED', s, { at: nowHHMM() });
        /* Service clock starts here: parked, phone out, reviewing the order. */
        if (!s.flow.serviceStartedAt) s.flow.serviceStartedAt = Date.now();
        s.flow.step = 'card';
      });
    },

    'flow-check': function (d) {
      withStop(d.id, function (s) {
        s.flow[d.key] = !s.flow[d.key];
        stepAutoAdvance(s, d.key);
      });
    },

    /* ---- step wizard navigation ---- */

    'step-next': function (d) {
      withStop(d.id, function (s) {
        if (!stepGate(s).ok) { toast(stepGate(s).why || 'Finish this step first'); return; }
        var seq = stepSequence(s);
        var i = seq.indexOf(s.flow.step);
        if (i === -1 || i >= seq.length - 1) return;
        if (s.flow.step === 'prearrival' && !s.flow.arrivedAt) s.flow.arrivedAt = Date.now();
        if (s.flow.step === 'payment') {
          /* Electronic overpay into an HSF account: Operator must reconcile
             it - never pretend the driver already holds that money. */
          var col = toCents(parseMoney(s.result.amountCollected));
          var dueC = stopDueCents(s);
          var electronic = s.result.payMethod === 'VENMO' || s.result.payMethod === 'ZELLE';
          if (electronic && dueC && col > dueC &&
              String(s.result.issue || '').indexOf('exceeds amount due') === -1) {
            s.result.issue = appendIssue(s.result.issue,
              s.result.payMethod + ' payment $' + money(fromCents(col)) + ' exceeds amount due $' + money(fromCents(dueC)) + ' — Operator review');
          }
          /* THE PAYMENT MILESTONE (5.0H.61). The driver has chosen a payment
             status, the gate above accepted it, and he is leaving the screen.
             That is when the payment fact becomes true — not two screens later
             when FINISH STOP happens to fire, which on 5 September never did.

             Note what this does NOT do: it does not fire because the payment
             screen opened, and it does not decide that electronic money has
             arrived. CASH/CHECK/VENMO/ZELLE/UNPAID stay exactly as explicit as
             they were, and the existing reconciliation rules still own whether
             an electronic payment counts as received. */
          recordPaymentMilestone(s);
        }
        s.flow.step = seq[i + 1];
      });
    },

    'step-back': function (d) {
      withStop(d.id, function (s) {
        var seq = stepSequence(s);
        var i = seq.indexOf(s.flow.step);
        if (i > 0) s.flow.step = seq[i - 1];
      });
    },

    'jump-group': function (d) {
      withStop(d.id, function (s) {
        /* v4.6: tabs are non-destructive view navigation. Jump anywhere up to
           the furthest step already reached (`flow.far`): earlier tabs open on
           their most-advanced step (the one with the answers on it), and the
           furthest tab resumes the exact prior substep. Nothing is reset.
           v4.6.1: tapping the tab of the step you are already on toggles to
           the group's FIRST step (and back). This is the escape hatch from
           screens without a BACK bar — e.g. mid-absent-wait, when the
           customer suddenly appears and the answer must change to YES. */
        var target = parseInt(d.group, 10);
        if (!isFinite(target)) return;
        var seq = stepSequence(s);
        var farIdx = seq.indexOf(s.flow.far);
        var curIdx = seq.indexOf(s.flow.step);
        if (farIdx < curIdx) farIdx = curIdx;
        var first = -1, best = -1;
        for (var i = 0; i <= farIdx && i < seq.length; i++) {
          /* Same group list the tabs were drawn from (5.0H.79) — otherwise a
             free stop's tabs and this lookup disagree after the missing Pay
             group and the driver lands on the wrong screen. */
          if (stepGroupIndex(seq[i], s) === target) { if (first === -1) first = i; best = i; }
        }
        if (best === -1) return;
        s.flow.step = seq[curIdx === best && first !== -1 ? first : best];
      });
    },

    'flow-present': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var newVal = (d.v === 'yes');
      /* Answered on the card screen (DP1): the card was read to answer it, and enough wood was
         either ticked there or settled at the barn. */
      if (s.flow.step === 'card') {
        if (!s.flow.enoughWood && enoughWoodKnown(s)) s.flow.enoughWood = true;
        if (!s.flow.enoughWood) { toast('Confirm you have enough wood first'); return; }
        s.flow.cardReviewed = true;
      }
      var hasWork = Object.keys(s.flow.checks).some(function (k) { return s.flow.checks[k]; }) ||
        stopLoadEntryCount(s) > 0 || s.flow.expectedAbsence !== null;
      /* v4.6: one active path per stop. Switching to ABSENT clears the
         present branch's conversation confirms. Switching to PRESENT (FR1)
         clears nothing: see switchToPresent. Shared delivery work (counts,
         loads, photo, cleanup, payment, review) is never touched. */
      var apply = function () {
        var switching = s.flow.present !== null && s.flow.present !== newVal;
        if (switching && newVal) {
          /* ABSENT TO HERE KEEPS THE RECORD (FR1). The knock, the call, the
             text and the video happened; wiping them made a customer who
             stepped out and back in cost the driver the whole absent routine
             again. See switchToPresent. */
          switchToPresent(s);
          saveShift();
          closeModal();
          render();
          return;
        }
        s.flow.present = newVal;
        if (switching) {
          /* Abandoning the present branch: only its conversation confirms. */
          delete s.flow.checks.placement;
          delete s.flow.checks.agenda;
          delete s.flow.checks.moisture;
          delete s.flow.checks.shown;
        }
        s.flow.step = newVal ? 'agenda' : 'absent';
        s.flow.far = s.flow.step;
        saveShift();
        closeModal();
        render();
      };
      if (s.flow.present !== null && s.flow.present !== newVal && hasWork) {
        openModal({
          title: 'Switch to ' + (newVal ? 'customer present' : 'customer absent') + '?',
          bodyHtml: newVal
            ? '<p>Nothing is cleared. The knock, call, texts and video stay on the record, and so do ' +
              'counts, loads, the photo, cleanup, payment, and review.</p>'
            : '<p>Switching clears only the ' +
              'customer-conversation confirms (placement, agenda, moisture, showed result)' +
              ' for this stop. Counts, loads, the photo, cleanup, payment, and review all stay saved.</p>',
          confirmLabel: 'Switch workflow',
          onConfirm: apply
        });
        return;
      }
      apply();
    },

    /* THE CUSTOMER CAME TO THE DOOR (FR1). One tap, no questions: the panel
       exists for the moment a person is standing in front of the driver. */
    'customer-here': function (d) {
      withStop(d.id, function (s) { switchToPresent(s); });
    },

    'flow-work-check': function (d) {
      withStop(d.id, function (s) {
        /* Two facts said in one breath are one tap (DP1): placement with the agenda, delivered
           with neat. Both fields are still written, so every reader of either is unchanged. */
        /* Placement and the agenda are separate since 4.20.14 (owner 2026-10-15), and the agenda is five
           points ticked one by one: it counts as said only when all five are. */
        if (/^agenda_/.test(d.key || '')) {
          var f0 = s.flow;
          if (agendaPointsLegacy(f0)) AGENDA_POINTS.forEach(function (p) { f0.checks['agenda_' + p.k] = true; });
          f0.checks[d.key] = !f0.checks[d.key];
          f0.checks.agenda = AGENDA_POINTS.every(function (p) { return !!f0.checks['agenda_' + p.k]; });
          stepAutoAdvance(s, 'agenda');
          return;
        }
        var pair = { delivered: 'neat' }[d.key];
        if (pair) {
          var on = !(s.flow.checks[d.key] && s.flow.checks[pair]);
          s.flow.checks[d.key] = on;
          s.flow.checks[pair] = on;
        } else {
          s.flow.checks[d.key] = !s.flow.checks[d.key];
        }
        stepAutoAdvance(s, d.key);   /* withStop records the milestone */
      });
    },
    /* The completion photo, taken and texted, is one answer; no signal is the other (DP1). */
    'flow-photo': function (d) {
      withStop(d.id, function (s) {
        if (s.flow.checks.photo && d.v !== 'sent') { s.flow.checks.photo = false; return; }
        s.flow.checks.photo = true;
        if (d.v === 'sent') s.flow.photoSent = true;
        stepAutoAdvance(s, 'photo');
      });
    },

    'flow-absent-check': function (d) {
      withStop(d.id, function (s) {
        s.flow[d.key] = !s.flow[d.key];
        /* v4.6: undoing a wait prerequisite fully cancels the 5-minute timer.
           Re-starting later begins a brand-new 5:00 — no hidden timestamp. */
        if ((d.key === 'knocked' || d.key === 'calledOnce') && !s.flow[d.key]) {
          if (d.key === 'knocked') s.flow.calledOnce = false;
          s.flow.waitStartedAt = null;
          s.flow.waitDone = false;
        }
        /* P2R: what the customer was told is still RECORDED — in the shared
           audit mirror, where communication history belongs — but it no longer
           lives on the stop or drives any decision. The call rule reads the
           approved promise instead. */
        if (d.key === 'etaTextSent' && s.flow.etaTextSent) {
          sharedMirror('ETA_SENT', s, {
            told_eta: s.flow.mapsArrival ? addMinutes(s.flow.mapsArrival, 5) : null,
            maps_arrival: s.flow.mapsArrival });
        }
      });
    },

    'flow-video-check': function (d) {
      withStop(d.id, function (s) { s.flow.videoChecks[d.key] = !s.flow.videoChecks[d.key]; });
    },

    /* ---- load-by-load counter ---- */

    'load-add': function (d) {
      var input = document.getElementById(d.input);
      var n = input ? parseInt(input.value, 10) : NaN;
      if (!isFinite(n) || n <= 0) { toast('Enter this load’s piece count first'); return; }
      var c = resolveCounter(d);
      if (!c) return;
      c.arr.push(n);
      if (d.input) setLoadDraft(d.input, '');   // committed, so the draft goes
      if (d.id) { var ls = getStop(d.id); if (ls) maybeRecordDelivered(ls); }
      saveShift();
      render();
    },

    'load-undo': function (d) {
      var c = resolveCounter(d);
      if (!c || !c.arr.length) return;
      var removed = c.arr.pop();
      saveShift();
      toast('Removed load of ' + removed);
      render();
    },

    'load-remove': function (d) {
      var c = resolveCounter(d);
      var i = parseInt(d.idx, 10);
      if (!c || !isFinite(i) || i < 0 || i >= c.arr.length) return;
      var removed = c.arr.splice(i, 1)[0];
      saveShift();
      toast('Removed load ' + (i + 1) + ' (' + removed + ')');
      render();
    },

    'load-adj': function (d) {
      var c = resolveCounter(d);
      if (!c) return;
      var next = c.adj + (parseInt(d.n, 10) || 0);
      /* Never let corrections push the running total negative. */
      if (sumLoads(c.arr, next) === 0 && next < -sumLoads(c.arr, 0)) next = -sumLoads(c.arr, 0);
      c.setAdj(next);
      saveShift();
      render();
    },

    /* v4.6: experienced drivers who kept a reliable mental count set it in
       one shot. The visual photo match / ±15% recheck still applies after. */
    'load-settotal': function (d) {
      var c = resolveCounter(d);
      if (!c) return;
      openModal({
        title: 'Set the total count',
        bodyHtml:
          '<p class="small">Only if you genuinely kept the count. The photo match and miscount recheck still apply afterward.</p>' +
          '<input type="number" inputmode="numeric" min="0" id="setTotalIn" class="input" style="width:100%;font-size:22px;padding:12px" placeholder="Total pieces">',
        confirmLabel: 'SET TOTAL',
        onConfirm: function () {
          var n = parseInt((document.getElementById('setTotalIn') || {}).value, 10);
          if (!isFinite(n) || n < 0) { toast('Enter the total piece count'); return; }
          c.arr.length = 0;
          if (n > 0) c.arr.push(n);
          c.setAdj(0);
          saveShift();
          closeModal();
          render();
        }
      });
      var inp = document.getElementById('setTotalIn');
      if (inp) inp.focus();
    },

    'load-reset': function (d) {
      var c = resolveCounter(d);
      if (!c) return;
      if (!c.arr.length && !c.adj) { render(); return; }
      openModal({
        title: 'Reset this count?',
        bodyHtml: '<p>Clears every recorded load and adjustment for this count. This cannot be undone.</p>',
        confirmLabel: 'Reset count',
        danger: true,
        onConfirm: function () {
          c.arr.length = 0;
          c.setAdj(0);
          saveShift();
          closeModal();
          render();
        }
      });
    },

    'visual-set': function (d) {
      withStop(d.id, function (s) {
        var sec = parseInt(d.sec, 10) || 0;
        if (d.v === 'MATCHES') {
          var total = stopSectionTotal(s, sec);
          if (total <= 0) { toast('Record your count first'); return; }
          var target = stopTargetCount(s);
          if (materiallyOff(total, target)) { s.flow.visual[sec] = 'RECHECK'; return; }
        }
        s.flow.visual[sec] = d.v;
        if (d.v === 'MATCHES') stepAdvanceIfDone(s, 'photomatch');
      });
    },

    'photo-sent-confirm': function (d) {
      withStop(d.id, function (s) { s.flow.photoSent = true; });
    },

    'custom-final': function (d) {
      withStop(d.id, function (s) {
        if (stopSectionTotal(s, 0) <= 0) { toast('Record the count first'); return; }
        s.flow.customFinal = true;
        s.flow.finalBy = 'CUSTOMER_SAID_STOP';
        s.flow.spaceFullAsk = false;
      });
    },

    /* SPACE FULL (0082): the rack/space is filled. First the driver confirms the actual count
       stacked; only then is it final. Nothing here records or implies a customer's approval. */
    'space-full': function (d) {
      withStop(d.id, function (s) {
        if (stopSectionTotal(s, 0) <= 0) { toast('Record the count first'); return; }
        s.flow.spaceFullAsk = true;
      });
    },
    'space-full-cancel': function (d) {
      withStop(d.id, function (s) { s.flow.spaceFullAsk = false; });
    },
    'space-full-confirm': function (d) {
      withStop(d.id, function (s) {
        if (stopSectionTotal(s, 0) <= 0) { toast('Record the count first'); return; }
        s.flow.customFinal = true;
        s.flow.finalBy = 'SPACE_FULL';
        s.flow.spaceFullAsk = false;
      });
    },

    'visual-confirm': function (d) {
      withStop(d.id, function (s) {
        s.flow.visual[parseInt(d.sec, 10) || 0] = 'MATCHES';
        stepAdvanceIfDone(s, 'photomatch');
      });
    },

    /* ---- order changes ---- */

    'goto-change': function (d) { go('change/' + d.id); },

    'change-type': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      if (!d.v) {
        /* back to the type menu: drop the unapplied proposal, keep history */
        if (s.change && s.change.status !== 'RECORDED') s.change = null;
      } else {
        var orig = (s.change && s.change.original) || null;
        s.change = newChange();
        s.change.original = orig;
        s.change.type = d.v;
        s.change.status = 'DRAFT';
        if (d.v === 'CUSTOM') { s.change.newPkg = 'CUSTOM'; s.change.newService = s.service; }
        if (d.v === 'CANCEL') { s.change.newPkg = ''; s.change.newService = s.service; }
      }
      saveShift();
      go('change/' + d.id);
    },

    'change-pick-pkg': function (d) {
      var s = getStop(d.id);
      if (!s || !s.change) return;
      var pk = stdPk(s);
      s.change.newPkg = d.v;
      s.change.newService = s.service;
      var base = pkgPriceCents(d.v, pk);
      /* Preserve a pre-selected dump discount; an at-door dump never gets one. */
      s.change.newAmount = money(fromCents(serviceCents(s, base)));
      saveShift();
      go('change/' + d.id);
    },

    'change-pick-service': function (d) {
      var s = getStop(d.id);
      if (!s || !s.change) return;
      var pk = stdPk(s);
      s.change.newService = d.v;
      if (d.v === 'STACKED') {
        s.change.newAmount = s.pkg === 'CUSTOM' ? '' : money(fromCents(pkgPriceCents(s.pkg, pk)));
      } else {
        s.change.newAmount = '';   // unchanged
      }
      saveShift();
      go('change/' + d.id);
    },

    'change-copy': function (d) { var s = getStop(d.id); if (s) copyText(buildOrderChangeMessage(s)); },
    'change-share': function (d) { var s = getStop(d.id); if (s) shareText(buildOrderChangeMessage(s)); },

    /* Apply a normal change: recorded, repriced, operator informed via the
       Outbox - no approval gate. `v` answers the inventory check. */
    'change-apply': function (d) {
      var s = getStop(d.id);
      if (!s || !s.change) return;
      applyOrderChange(s);
      obAdd('ORDER CHANGE', buildOrderChangeMessage(s), { stopId: s.id + ':chg', customer: s.name });
      saveShift();
      if (d.v === 'NO' || d.v === 'NOTSURE') {
        var helpMsg = SOP.MESSAGES.helpReload({
          driver: shift.driverName || '[NAME]',
          location: s.address || s.name || '[LOCATION]',
          issue: 'Order increased at ' + (s.name || 'stop') + ' - may not be able to complete the next stop as planned',
          decision: 'Reload plan / next-stop timing'
        });
        obAdd('HELP/RELOAD', helpMsg, { stopId: s.id + ':help', customer: s.name });
        saveShift();
        go('invhelp/' + s.id);
        return;
      }
      toast('Change recorded');
      go('stop/' + d.id);
    },

    'cancel-stage': function (d) {
      var s = getStop(d.id);
      if (!s || !s.change) return;
      s.change.cancelStage = d.v;
      saveShift();
      go('change/' + d.id);
    },

    'cancel-confirm': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var after = d.v === 'AFTER';
      openModal({
        title: after ? 'Confirm: canceled after unloading' : 'Confirm cancellation?',
        bodyHtml: after
          ? '<p>Wood has been handled per the operator (or reloaded). The stop is marked CANCELED with the exception flagged, and the cancellation update goes to the Outbox.</p>'
          : '<p>$0 due, no delivery, no COMPLETE message. The cancellation update goes to the Outbox. Call the Operator as soon as practical.</p>',
        confirmLabel: 'MARK CANCELED',
        danger: true,
        onConfirm: function () {
          cancelStop(s, after, s.flow.cancelNote || '');
          saveShift();
          closeModal();
          if (practiceState.active) { finishPracticeScenario(s); return; }
          toast('Stop canceled');
          go('stops');
        }
      });
    },

    'invhelp-copy': function (d) { copyText(currentMsgText()); },
    'invhelp-share': function (d) { shareText(currentMsgText()); },

    'absent-expected': function (d) {
      withStop(d.id, function (s) {
        s.flow.expectedAbsence = (d.v === 'yes');
        s.flow.absentStage = 'ask';
      });
    },

    'absent-info': function (d) {
      withStop(d.id, function (s) {
        s.flow.infoSufficient = (d.v === 'yes');
        s.flow.absentText = null;
      });
    },

    'absent-start-timer': function (d) {
      withStop(d.id, function (s) { s.flow.waitStartedAt = Date.now(); s.flow.waitDone = false; });
    },

    /* Cancel the running wait entirely; the next start is a fresh 5:00. */
    'absent-reset-timer': function (d) {
      withStop(d.id, function (s) { s.flow.waitStartedAt = null; s.flow.waitDone = false; });
    },

    'absent-copy': function (d) { var s = getStop(d.id); if (s) copyText(absentCurrentText(s)); },
    /* The number comes with the action (5.0H.59, Phase 1C). Share is gone from
       the three customer messages: it opened Messages addressed to nobody. */
    'absent-text': function (d) {
      var s = getStop(d.id);
      if (s) textCustomer(s.phone, absentCurrentText(s), { stopId: s.id, kind: 'ABSENT' });
    },

    'help-copy': function (d) { copyText(currentMsgText()); },
    'help-share': function (d) { shareText(currentMsgText()); },

    'absent-moveon': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      openModal({
        title: 'Move on from this stop?',
        bodyHtml: '<p>This marks <strong>' + esc(s.name || 'the stop') + '</strong> as moved on. ' +
          'No delivery was made, so no COMPLETE message is generated. The operator has been notified.</p>',
        confirmLabel: 'Mark moved on',
        onConfirm: function () {
          s.status = 'SKIPPED';
          s.result.issue = MOVED_ON_ISSUE;
          s.result.completedAt = Date.now();
          saveShift();
          closeModal();
          if (practiceState.active) { finishPracticeScenario(s); return; }
          go('stops');
        }
      });
    },

    'flow-pulledaway': function (d) {
      withStop(d.id, function (s) {
        s.flow.pulledAway = true;
        if (!s.flow.deliveryWorkEndedAt) s.flow.deliveryWorkEndedAt = Date.now();
        s.flow.step = 'complete';
      });
    },

    'pay-method': function (d) {
      withStop(d.id, function (s) { s.result.payMethod = d.v; });
    },

    'review-outcome': function (d) {
      withStop(d.id, function (s) {
        s.result.reviewOutcome = d.v;
        if (d.v !== 'ASKED') s.result.reviewAgreed = false;
        /* THANKED THE REVIEWER is a whole answer (DP1). ASKED waits for what happened next, and
           NOT ASKED waits for the reason, so neither moves on here. */
        if (d.v === 'ALREADY REVIEWED') stepAdvanceIfDone(s, 'review');
      });
    },

    'review-agreed': function (d) {
      withStop(d.id, function (s) {
        s.result.reviewDetail = d.v === 'scanned' ? 'SCANNED' : d.v === 'link' ? 'NEEDS_LINK' : 'NO_COMMIT';
        s.result.reviewAgreed = d.v !== 'no';
        stepAdvanceIfDone(s, 'review');
      });
    },

    /* Finish the stop: the COMPLETE message must exist (SENT, or explicitly
       left PENDING SEND in the Outbox). No Next ETA — the next stop's ETA is
       created when that stop opens on NAVIGATE / SEND ETA.
       The service clock ends here — later corrections never move it. */
    'finish-stop': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      if (serverOnlyDone(s)) return;   // HSF already holds this stop; no COMPLETE message from here
      if (!stepGate(s).ok) { toast(stepGate(s).why || 'Finish this step first'); return; }
      var entry = obAdd('COMPLETE', buildCompleteMessage(s), { stopId: s.id, customer: s.name });
      if (!s.flow.completeMessageCreatedAt) s.flow.completeMessageCreatedAt = entry.createdAt;
      s.status = 'COMPLETE';

      /* Report the facts the Operator needs, in the order they matter. */
      /* PAYMENT IS NO LONGER RE-SENT FROM HERE (5.0H.61).

         The tip has to leave the phone (5.0H.21) — it does, from the payment
         milestone, which now carries the identical payload.

         WHY THE UNCONDITIONAL RESEND HAD TO GO. This used to be the only place
         payment was reported. Now the payment screen reports it when the driver
         actually chooses, and a change of mind sends a correction. If this line
         still fired unconditionally it would re-send whatever the stop object
         happened to hold at FINISH STOP — which is the definition of a stale
         final payload overwriting a newer correction, and exactly the failure
         mode the design is meant to remove.

         So it is a catch-up, not a resend: it fires only if the payment
         milestone never went out at all (a driver who somehow reached the end
         without leaving the payment step forwards), and otherwise it re-checks
         for an unsent correction and nothing more. */
      if (!s.flow.paymentRecordedAt) recordPaymentMilestone(s);
      else paymentCorrection(s);

      /* THE SERVICE CLOCK, STAMPED BEFORE IT IS REPORTED (5.0H.61).

         `completed_at` was read into the COMPLETE payload on the line below and
         only assigned two lines later, so every COMPLETE event this app has
         ever sent carried the PREVIOUS value — null on a first completion. The
         Operator's completion time came from the server's receipt time instead,
         which is close enough to look right and wrong whenever the phone was
         offline at the moment of finishing. */
      if (!s.result.completedAt) s.result.completedAt = Date.now();
      if (!s.flow.serviceEndedAt) s.flow.serviceEndedAt = s.result.completedAt;

      sharedMirror('REVIEW_STATUS', s, {
        outcome: s.result.reviewOutcome || 'NOT ASKED', detail: s.result.reviewDetail || ''
      });
      sharedMirror('COMPLETE', s, {
        pkg: pkgLabel(s), service: s.service, at_door_dump: !!s.atDoorDump,
        pieces: stopTotalPieces(s),
        custom_pieces: s.pkg === 'CUSTOM' ? stopTotalPieces(s) : null,
        count_basis: s.pkg === 'CUSTOM' ? (s.flow.finalBy || null) : null,
        issue: String(s.result.issue || '').trim() || 'NONE',
        service_started_at: s.flow.serviceStartedAt || null,
        completed_at: s.result.completedAt || null,
        photo_sent: !!s.flow.photoSent
      });
      if (String(s.result.issue || '').trim()) {
        sharedMirror('EXCEPTION', s, { severity: 'WARN', type: 'DRIVER_ISSUE', message: String(s.result.issue).trim() });
      }
      /* Stamped above, before the COMPLETE payload read it. Left as a comment
         rather than a duplicate assignment so the ordering stays deliberate. */
      saveShift();
      if (practiceState.active) { finishPracticeScenario(s); return; }
      if (!s.timingRecorded) { recordTiming(s); s.timingRecorded = true; saveShift(); }
      var next = nextPendingStop();
      toast(next
        ? 'Done — next: ' + (next.name || 'next stop') + (entry.status === 'SENT' ? '' : ' (COMPLETE in Outbox)')
        : 'Stop complete' + (entry.status === 'SENT' ? '' : ' — COMPLETE is in the Outbox'));

      /* IS THERE A NEWER ROUTE? ASK NOW, BECAUSE NOW IS SAFE
         (5.0H.57, Parts 32-37).

         The app used to look for a newer route on open, on returning to the
         foreground, on reconnecting, or when somebody tapped SYNC. A driver
         who keeps the app open all morning — which is what a driver does —
         hits none of those, so a change Harlan sent at half past ten sat on the
         server while the old route was driven.

         Finishing a customer is the one moment where a changed destination
         costs nothing: he is parked, the truck is still, and the next thing he
         does is drive. It is bounded and non-blocking, so a driveway with one
         bar of signal never leaves him waiting — the route already on the
         phone is untouched and he carries on. Nothing is applied here either;
         it becomes an update he can take, and the render below shows it. */
      if (window.HSF && HSF.shared && HSF.shared.checkAtBoundary && !practiceState.active) {
        HSF.shared.checkAtBoundary().then(function () {
          /* `renderIfIdle` rather than `render`: it declines while a field is
             focused or a sheet is open, so a background answer can never yank
             a screen out from under somebody mid-tap. */
          if (window.HSFApp && window.HSFApp.renderIfIdle) window.HSFApp.renderIfIdle();
        }).catch(function () { /* a failed check is not a failed delivery */ });
      }

      if (next) go('stop/' + next.id);
      else go('endroute');
    },

    /* ---- reopen / corrections ---- */

    'reopen-stop': function (d) {
      var s = getStop(d.id);
      if (!s || s.status !== 'COMPLETE') return;
      if (serverOnlyDone(s)) return;   // nothing local to reopen or correct
      snapshotCompletion(s);
      s.reopened = true;
      if (d.step === 'edit') { saveShift(); go('stopedit/' + s.id); return; }
      s.flow.step = d.step || 'complete';
      saveShift();
      go('stop/' + s.id);
    },

    'correction-review': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      if (serverOnlyDone(s)) return;
      var diff = correctionDiff(s);
      if (!diff.length) {
        s.reopened = false;
        saveShift();
        toast('No changes — nothing to correct');
        go('stop/' + s.id);
        return;
      }
      openModal({
        title: 'Send this correction?',
        bodyHtml: '<div class="msg">' + esc(buildCorrectionMessage(s)) + '</div>' +
          '<p class="small muted">The original completion stays on record. This goes to the Outbox as a required message.</p>',
        confirmLabel: 'SAVE CORRECTION → OUTBOX',
        cancelLabel: 'Keep editing',
        onConfirm: function () {
          obAdd('CORRECTION', buildCorrectionMessage(s), { stopId: s.id + ':corr', customer: s.name });
          sharedMirror('CORRECTION', s, {
            changes: correctionDiff(s),
            affects_money: correctionDiff(s).some(function (c) { return /Payment|Amount/.test(c); }),
            affects_logistics: correctionDiff(s).some(function (c) { return /Package|Pieces/.test(c); })
          });
          s.corrected = true;
          s.reopened = false;
          saveShift();
          closeModal();
          toast('Correction saved to Outbox');
          if (practiceState.active && practiceState.scenario === 'correction') { finishPracticeScenario(s); return; }
          go('stop/' + s.id);
        }
      });
    },

    /* ---- standards drift ---- */

    'std-keep': function (d) {
      withStop(d.id, function (s) { s.stdDriftAck = true; });
    },

    'std-update': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      openModal({
        title: 'Update this stop to the new standards?',
        bodyHtml: '<p>Targets and prices for this stop change to the current standards (rev ' + (settings.pkgRev || 1) +
          '). Photo-match confirmations reset because the target changed; recorded loads are kept.</p>',
        confirmLabel: 'Update this stop',
        onConfirm: function () {
          s.std = { rev: settings.pkgRev || 1, packages: JSON.parse(JSON.stringify(settings.packages)) };
          s.stdDriftAck = true;
          s.flow.visual = {};
          saveShift();
          closeModal();
          render();
        }
      });
    },

    /* ---- Better Value ---- */

    'bv-keep': function (d) {
      withStop(d.id, function (s) { s.bvDismissed = true; });
    },

    'bv-upgrade': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var pk = stdPk(s);
      var c = s.change && s.change.original ? s.change : newChange();
      if (!c.original) c.original = { pkg: s.pkg, customDesc: s.customDesc, amountDue: s.amountDue, service: s.service };
      c.type = 'UPGRADE';
      c.status = 'RECORDED';
      c.newPkg = d.v;
      c.newService = s.service;
      var base = pkgPriceCents(d.v, pk);
      c.newAmount = money(fromCents(serviceCents(s, base)));
      s.change = c;
      applyOrderChange(s);
      obAdd('ORDER CHANGE', buildOrderChangeMessage(s), { stopId: s.id + ':chg', customer: s.name });
      saveShift();
      toast('Upgraded — keep stacking to the new target');
      render();
    },

    /* ---- quick tools ---- */

    'qt-photo': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var pk = stdPk(s);
      var key = s.pkg;
      var extra = '';
      if (s.pkg === 'SENIOR') key = 'JUNIOR';
      if (s.pkg === 'CUSTOM') {
        var total = stopSectionTotal(s, 0);
        key = total >= (pk.SOPHOMORE.count + pk.JUNIOR.count) / 2 ? 'JUNIOR'
            : total >= (pk.FRESHMAN.count + pk.SOPHOMORE.count) / 2 ? 'SOPHOMORE' : 'FRESHMAN';
        extra = '<p class="small muted center">Current count: <strong>' + total + '</strong> — nearest reference shown.</p>';
      }
      var meta = SOP.PACKAGE_META[key];
      openSheet('Package photo',
        extra +
        '<div class="refphoto"><img src="' + meta.photo + '" alt="Official ' + esc(meta.label) + ' package reference photo">' +
        '<div class="refphoto-cap">Official ' + esc(meta.label) + ' reference' +
        (s.pkg === 'SENIOR' ? ' (per Senior section)' : '') + '</div></div>' +
        (s.pkg !== 'CUSTOM' ? btn('SHOW CUSTOMER', 'qt-photoshow', 'btn--primary', { id: s.id }) : ''));
    },

    'qt-dispute': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var key = s.pkg === 'SENIOR' ? 'JUNIOR' : (s.pkg === 'CUSTOM' ? null : s.pkg);
      var meta = key ? SOP.PACKAGE_META[key] : null;
      openSheet('It looks wrong / short',
        '<div class="note note--info"><strong>No arguing — compare together.</strong></div>' +
        (meta
          ? '<div class="refphoto"><img src="' + meta.photo + '" alt="Official ' + esc(meta.label) + ' package reference photo">' +
            '<div class="refphoto-cap">Official ' + esc(meta.label) + ' volume reference</div></div>'
          : '<p class="small muted">Custom order — show the recorded count (' + stopTotalPieces(s) + ' pieces) and how it was counted load by load.</p>') +
        '<ol style="padding-left:20px;margin:12px 0">' +
          '<li>Show this photo next to the delivery.</li>' +
          '<li>Ask what looks different to them.</li>' +
          '<li>Adjust reasonably if something real is off.</li>' +
          '<li>Recheck the photo match after adjusting.</li>' +
        '</ol>' +
        '<div class="note note--warn small">Unresolved, material, or the customer is upset \u2192 CALL THE OPERATOR. Never argue.</div>' +
        phoneAction('CALL OPERATOR', settings.operatorPhone, ''));
    },

    /* v4.6 quick tool: one chooser, then a full CUSTOMER VIEW per QR. */
    'qt-qrcodes': function (d) {
      var s = getStop(d.id);
      var already = s && s.reviewStatus === 'ALREADY';
      openSheet('QR codes',
        (already ? '<div class="note note--warn small"><strong>Review on file' + (s && s.reviewOnFile ? ': ' + esc(s.reviewOnFile) : '') + '.</strong> Thank that person — anyone else who has not personally reviewed may still be asked.</div>' : '') +
        btn('GOOGLE REVIEW', 'qt-qrshow', 'btn--dark btn--big', { id: d.id, v: 'review' }) +
        btn('VENMO', 'qt-qrshow', 'btn--dark btn--big', { id: d.id, v: 'venmo' }) +
        btn('ZELLE', 'qt-qrshow', 'btn--dark btn--big', { id: d.id, v: 'zelle' }) +
        '<p class="small muted center" style="margin-top:8px">Each opens a large customer view. All three work offline.</p>');
    },

    'qt-qrshow': function (d) {
      var kinds = {
        review: { img: './assets/img/qr-google-review.png', alt: 'Google review QR code', cap: 'SCAN TO LEAVE A GOOGLE REVIEW',
          fb: settings.reviewLink ? 'Link if the QR will not scan: ' + esc(settings.reviewLink) : '' },
        venmo: { img: './assets/img/qr-venmo.png', alt: 'High School Firewood Venmo QR code', cap: 'SCAN TO PAY WITH VENMO',
          fb: settings.venmoHandle ? 'Recipient: ' + esc(settings.venmoHandle) : '' },
        zelle: { img: './assets/img/qr-zelle.png', alt: 'Official High School Firewood Zelle QR code', cap: 'SCAN TO PAY WITH ZELLE',
          fb: settings.zelleRecipient ? 'Recipient: ' + esc(settings.zelleRecipient) + ' · shows as ' + esc(ZELLE_BUSINESS_NAME) : '' }
      };
      var k = kinds[d.v];
      if (!k) return;
      openSheet('Show the customer', customerViewHtml(k.img, k.alt, k.cap, k.fb));
    },

    'qt-photoshow': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var key = s.pkg === 'SENIOR' ? 'JUNIOR' : s.pkg;
      var meta = SOP.PACKAGE_META[key];
      if (!meta || !meta.photo) return;
      openSheet('Show the customer',
        customerViewHtml(meta.photo, 'Official ' + meta.label + ' package reference photo',
          'VOLUME REFERENCE — ' + meta.label.toUpperCase(), ''));
    },

    'goto-outbox': function () { go('outbox'); },

    'prearrival-copy': function (d) { copyBoundTextarea('stop.' + d.id + '.flow.prearrivalText', d.id, 'prearrival'); },
    'prearrival-text': function (d) {
      textBoundTextarea('stop.' + d.id + '.flow.prearrivalText', d.id, 'ETA');
    },
    'prearrival-reset': function (d) {
      withStop(d.id, function (s) { s.flow.prearrivalText = null; });
    },

    'thanks-reset': function (d) {
      withStop(d.id, function (s) { s.flow.thankYouText = null; });
    },

    'thanks-copy': function (d) { copyBoundTextarea('stop.' + d.id + '.flow.thankYouText', d.id, 'thanks'); },
    'thanks-text': function (d) {
      textBoundTextarea('stop.' + d.id + '.flow.thankYouText', d.id, 'THANK_YOU');
    },

    'complete-copy': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      if (serverOnlyDone(s)) return;   // no COMPLETE message for a stop HSF recorded
      var entry = obAdd('COMPLETE', buildCompleteMessage(s), { stopId: s.id, customer: s.name });
      if (!s.flow.completeMessageCreatedAt) { s.flow.completeMessageCreatedAt = entry.createdAt; saveShift(); }
      copyText(entry.text);   // copy never marks sent
    },
    'complete-share': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      if (serverOnlyDone(s)) return;   // no COMPLETE message for a stop HSF recorded
      var entry = obAdd('COMPLETE', buildCompleteMessage(s), { stopId: s.id, customer: s.name });
      if (!s.flow.completeMessageCreatedAt) { s.flow.completeMessageCreatedAt = entry.createdAt; saveShift(); }
      obShare(entry.id);
    },

    /* ---- Outbox ---- */

    'ob-copy': function (d) { var e = obEntry(d.obid); if (e) copyText(e.text); },
    'ob-share': function (d) { obShare(d.obid); },
    'ob-mark': function (d) {
      var e = obEntry(d.obid);
      if (!e) return;
      openModal({
        title: 'DID THIS MESSAGE SEND?',
        bodyHtml: '<div class="msg">' + esc(e.text) + '</div>' +
          '<p class="small muted">Only answer YES if you watched it actually send in Messages.</p>',
        confirmLabel: 'YES — MARK SENT',
        cancelLabel: 'NO / KEEP PENDING',
        onConfirm: function () { obMarkSent(e.id); closeModal(); render(); },
        onCancel: function () { closeModal(); }
      });
    },

    /* COPYING A MESSAGE IS NOT FINISHING A DAY (5.0H.66).

       Both of these used to emit ROUTE_COMPLETE and end location sharing. A
       COMMUNICATION action was the authority for a business fact: a driver who
       never tapped Copy never closed the route, and one who tapped it twice
       from the driveway closed it twice, early, from the wrong place.

       They are what they look like now — a message going to the Operator. The
       day is closed by FINISH DAY, and location sharing ends there. */
    'routecomplete-copy': function () {
      var e = obAdd('ROUTE COMPLETE', buildRouteCompleteMessage(), {});
      copyText(e.text);
    },
    'routecomplete-share': function () {
      var e = obAdd('ROUTE COMPLETE', buildRouteCompleteMessage(), {});
      obShare(e.id);
    },

    'summary-copy': function () { copyText(buildRouteSummary()); },
    'summary-share': function () { shareText(buildRouteSummary()); },

    'timing-copy': function () { copyText(timingLogText()); },
    'timing-share': function () { shareText(timingLogText()); },

    'training-copy': function (d) { copyText(buildTrainingMessage(d.scenario)); },
    'training-share': function (d) { shareText(buildTrainingMessage(d.scenario)); },

    'operator-help-copy': function () {
      var e = obAdd('HELP/RELOAD', currentMsgText(), {});
      (function () {
        var st = nextPendingStop();
        if (st) sharedMirror('HELP_RELOAD', st, { issue: shift.helpIssue || '', decision: shift.helpDecision || '' });
      })();
      copyText(e.text);
    },
    'operator-help-share': function () {
      var e = obAdd('HELP/RELOAD', currentMsgText(), {});
      (function () {
        var st = nextPendingStop();
        if (st) sharedMirror('HELP_RELOAD', st, { issue: shift.helpIssue || '', decision: shift.helpDecision || '' });
      })();
      obShare(e.id);
    },

    'copy-zelle': function () { copyText(settings.zelleRecipient); },
    'copy-reviewlink': function () { copyText(settings.reviewLink); },

    'calc-dumped': function () {
      shift.calcDumped = !shift.calcDumped;
      saveShift();
      render();
    },

    'clear-shift': function () {
      /* FAIL CLOSED (5.0H.66).

         This guard used to live only in the render, as a disabled button. A
         deep link, a stale bundle, a future refactor of the screen, or anything
         calling the action directly would erase every customer on the phone —
         including stops nobody had finished and a day nobody had recorded.

         The two things that must be true are checked HERE, where the erasing
         happens, and the refusal says which one is missing. */
      var open = unresolvedStops();
      if (open.length) {
        openModal({
          title: 'Not yet — there is unfinished work',
          bodyHtml: '<div class="note note--danger"><strong>' + open.length + ' stop' +
            (open.length === 1 ? ' is' : 's are') + ' still open.</strong></div>' +
            '<p>Clearing now would erase the only record of ' +
            (open.length === 1 ? 'that customer' : 'those customers') +
            ' on this phone. Finish ' + (open.length === 1 ? 'it' : 'them') +
            ' or record what happened first.</p>',
          confirmLabel: 'OK'
        });
        return;
      }
      var dc = dayClose();
      if (!dc.closed) {
        openModal({
          title: 'Finish the day first',
          bodyHtml: '<p>The day has not been closed on this phone, so there is no ' +
            'record of the closeout anywhere yet.</p>' +
            '<p>Tap <strong>FINISH DAY</strong>, then clear.</p>',
          confirmLabel: 'OK'
        });
        return;
      }

      openModal({
        title: 'End shift and clear customer data?',
        bodyHtml:
          (obPending().length
            ? '<div class="note note--danger"><strong>' + obPending().length + ' required message(s) are still PENDING SEND.</strong> Those obligations survive the clear — and each one purges itself the moment you confirm it sent.</div>'
            : '') +
          '<p>This permanently removes every customer name, phone number, address, note, completed checklist, and <strong>every already-SENT message</strong> from this phone. The app does not stay a browsable customer database.</p>' +
          '<p><strong>Copy or share the route summary first if the Operator still needs it.</strong></p>' +
          (!dc.synced
            ? '<div class="note note--warn"><strong>This day is closed on the phone and has not synced yet.</strong> ' +
              'The closeout and anything still queued are kept and go up on their own. ' +
              'Only the customer information is being cleared.</div>'
            : '') +
          '<p class="small muted">Your settings, practice results, the anonymized timing log, the SOP reference and the offline files are kept.</p>',
        confirmLabel: 'Clear customer data',
        danger: true,
        onConfirm: function () {
          /* Settled privacy rule (Pass 4.2): the phone must not remain a
             browsable customer database. SENT messages are purged with the
             shift; only PENDING obligations survive, flagged so they purge
             themselves the moment the driver confirms they finally sent. */
          outbox = outbox.filter(function (e) { return e.status === 'PENDING'; });
          outbox.forEach(function (e) { e.orphan = true; });
          writeJSON(OUTBOX_KEY, outbox);
          /* WHAT SURVIVES, AND WHY (5.0H.66). The day-close record and the
             offline event queue live in their own storage keys, deliberately
             not in the shift, so that clearing customer data cannot destroy a
             closeout or an unsent delivery. The shift is the browsable customer
             database; that is the thing being erased, and only that. */
          realShift = shift = newShift();
          saveShift();
          closeModal();
          toast('Shift cleared');
          go('home');
        }
      });
    }
  };

  /* Records the physical return once, against the final load, and mirrors it
     to the server with the word that is TRUE for where they actually are.
     RETURNED_TO_BARN is only ever written for the barn. */
  function recordReturn(kind, label) {
    var at = new Date().toISOString();
    shift.returnConfirmedAt = at;
    shift.returnKind = kind;
    if (kind === 'HANDOFF') shift.returnLabel = label || '';
    var last = loadCount();
    var st = loadState(last);
    if (!st.returnedAt) st.returnedAt = at;
    saveShift();
    sharedLoadEvent(last, kind === 'BARN' ? 'RETURNED_TO_BARN' : 'RETURNED_TO_HANDOFF',
      kind === 'HANDOFF' ? ('Handed off at ' + (label || '')) : '');
    toast(kind === 'BARN' ? 'Back at the barn' : 'Hand-off recorded');
    render();
  }

  function withStop(id, mutate, d) {
    var s = getStop(id);
    if (!s) return;
    mutate(s);
    /* 5.0H.61 — the delivery fact can become true from several directions: the
       delivered box, the final custom count, or a correction that brings the
       count up to what was ordered. Checking here catches all of them rather
       than relying on somebody remembering to add the call to the next one. */
    maybeRecordDelivered(s);
    saveShift();
    render();
  }

  function currentMsgText() {
    var block = el('msgBlock');
    return block ? block.textContent : '';
  }

  function absentCurrentText(s) {
    var ta = document.querySelector('[data-bind="stop.' + s.id + '.flow.absentText"]');
    if (ta) return ta.value;
    return s.flow.absentText || '';
  }

  function copyBoundTextarea(bind) {
    var ta = document.querySelector('[data-bind="' + bind + '"]');
    if (ta) copyText(ta.value);
  }
  function shareBoundTextarea(bind) {
    var ta = document.querySelector('[data-bind="' + bind + '"]');
    if (ta) shareText(ta.value);
  }

  /* THE EDITED WORDS, TO THE RIGHT CUSTOMER. The driver may have changed the
     message in the box; what gets copied is what is on the screen, not the
     template it started as. */
  function textBoundTextarea(bind, stopId, kind) {
    var ta = document.querySelector('[data-bind="' + bind + '"]');
    var s = getStop(stopId);
    if (!ta || !s) return;
    textCustomer(s.phone, ta.value, { stopId: stopId, kind: kind });
  }

  /* Event delegation. `data-id` is the stop id; checklist item ids ride on
     `data-id` too, so checkRow writes the stop id into `data-stopid`. */
  /* Double-tap / lag protection: identical actions within 350ms are dropped,
     and the tapped button is disabled until the re-render (or 600ms) so a
     laggy screen can never double-fire ADD LOAD, MARK SENT, COMPLETE, etc. */
  var lastTap = { key: '', at: 0 };

  /* A label for the checkpoint, so the recovery view can say what the driver was
     doing rather than showing a bare step name. */
  function checkpointTypeFor(act) {
    var a = String(act || '');
    if (a.indexOf('load-') === 0 || a.indexOf('count-') === 0) return 'COUNT';
    if (a.indexOf('pay') === 0 || a.indexOf('zelle') === 0) return 'PAYMENT';
    if (a.indexOf('review') === 0) return 'REVIEW';
    if (a.indexOf('complete') === 0 || a === 'finish-stop') return 'COMPLETE';
    if (a.indexOf('end-') === 0 || a.indexOf('closeout') === 0) return 'CLOSEOUT';
    if (a.indexOf('shared-') === 0) return 'ROUTE';
    return 'STEP';
  }

  /* =============================================================
     ONE FULL-SCREEN VIEWER (livefix-3-store-4, Driver 4.20.14 / v80)

     Owner 2026-10-15: tap a photo, a QR code, or the order and it fills the phone. A customer scanning a
     QR off a driver's screen, or a frustrated customer who wants to SEE what they ordered, needs it big.
     One component for every image and for the order: a black layer over everything (the sheet too), the
     thing scaled to fit, a big CLOSE, and a tap anywhere, Escape, or Back closes it.

     It is deliberately NOT a data-act. The click delegation ends every action with saveShift() and a
     server checkpoint; looking at a picture is not work and records nothing (like the logo).
     ============================================================= */
  /* EVERY PICTURE (release-c-1, owner 2026-10-16: "it should apply to everything"): any image on any Driver screen or
     sheet opens full screen, not only the ones a selector happened to list. Only the app's own logo is left alone. */
  var ZOOM_IMG_SEL = 'img';
  function zoomableImg(img) {
    return !!img && !!img.matches && img.matches(ZOOM_IMG_SEL) && !img.closest('#zoomView') &&
      !img.classList.contains('appbar-mark') && !img.closest('.hero') && !img.closest('[data-act]');
  }
  var Zoom = (function () {
    var box = null, pushed = false, lastFocus = null;
    function ensure() {
      if (box) return box;
      box = document.createElement('div');
      box.id = 'zoomView';
      box.className = 'zoom';
      box.hidden = true;
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.innerHTML = '<button type="button" class="zoom-close" aria-label="Close">CLOSE <span aria-hidden="true">✕</span></button>' +
        '<div class="zoom-body"></div>';
      /* A tap anywhere closes, the picture included: there is nothing to do on this layer but look. */
      box.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); close(false); });
      document.body.appendChild(box);
      return box;
    }
    function open(html, label, kind) {
      ensure();
      lastFocus = document.activeElement;
      box.querySelector('.zoom-body').innerHTML = html;
      box.setAttribute('aria-label', label || 'Full screen');
      box.className = 'zoom zoom--' + (kind || 'img');
      box.hidden = false;
      document.body.classList.add('zoom-open');
      /* Back closes it: one history entry for the viewer, same address, so no screen change. */
      if (!pushed) { try { history.pushState({ hsfZoom: 1 }, ''); pushed = true; } catch (e) { pushed = false; } }
      try { box.querySelector('.zoom-close').focus(); } catch (e) { /* focus is a courtesy */ }
    }
    function close(fromBack) {
      if (!box || box.hidden) return;
      box.hidden = true;
      box.querySelector('.zoom-body').innerHTML = '';
      document.body.classList.remove('zoom-open');
      if (pushed) { pushed = false; if (!fromBack) { try { history.back(); } catch (e) { /* nothing to undo */ } } }
      try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) { /* gone with a render */ }
    }
    function isOpen() { return !!box && !box.hidden; }
    return { open: open, close: close, isOpen: isOpen };
  })();

  function zoomImage(img) {
    var qr = !!(img.closest && img.closest('figure.qr')) || /qr/i.test(img.getAttribute('src') || '');
    var alt = img.getAttribute('alt') || 'Picture';
    var cap = '';
    var fig = img.closest ? img.closest('figure.qr, .refphoto') : null;
    var capEl = fig ? fig.querySelector('figcaption, .refphoto-cap') : null;
    if (capEl) cap = (capEl.textContent || '').trim();
    Zoom.open('<img class="zoom-img' + (qr ? ' zoom-img--qr' : '') + '" src="' + esc(img.getAttribute('src') || '') +
      '" alt="' + esc(alt) + '">' + (cap ? '<p class="zoom-cap">' + esc(cap) + '</p>' : ''), alt, qr ? 'qr' : 'img');
  }

  /* THE ORDER, BIG ENOUGH TO READ AT ARM'S LENGTH. Only what this stop already shows the driver: the name as
     the app shows it, the address line, what was ordered, the pieces, stacked or dumped, the amount and a
     delivery fee when there is one. No phone number, no email, nothing new. */
  function zoomOrder(s) {
    if (!s) return;
    var lines = stopLines(s);
    var what = lines.length > 1
      ? lines.map(function (l) { return (l.quantity > 1 ? l.quantity + ' × ' : '') + lineLabel(l); })
      : [pkgLabel(s)];
    var rows = [];
    rows.push(['Order', what.map(esc).join('<br>')]);
    rows.push(['Pieces', esc(isFillStop(s) ? 'Fill the space' : (totalPieces(s) ? String(totalPieces(s)) : 'Not set'))]);
    if (s.service) rows.push([s.service === 'DUMPED' ? 'Delivery' : 'Stacking', esc(s.service === 'DUMPED' ? 'Dumped' : (s.service === 'STACKED' ? 'Stacked' : s.service))]);
    var fee = stopSurchargeCents(s);
    if (fee > 0) rows.push(['Delivery fee', '$' + esc(money(fromCents(fee)))]);
    rows.push([paymentDue(s) ? 'Amount due' : 'Payment', esc(amountDueWords(s).replace(/\s*\u2014\s*/g, ', '))]);
    Zoom.open(
      '<div class="zoom-order" data-zoom-order-view="' + esc(s.id) + '">' +
        '<p class="zoom-order-name">' + esc(s.name || 'Your order') + '</p>' +
        (s.address ? '<p class="zoom-order-addr">' + esc(s.address) + '</p>' : '') +
        '<dl>' + rows.map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>' +
      '</div>', 'The order', 'order');
  }

  /* After every render: each zoomable picture is a button for a screen reader and the keyboard too. */
  function decorateZoomables() {
    try {
      Array.prototype.forEach.call(document.querySelectorAll(ZOOM_IMG_SEL), function (img) {
        if (!zoomableImg(img)) return;
        if (img.getAttribute('data-zoomable') === '1') return;
        img.setAttribute('data-zoomable', '1');
        img.setAttribute('role', 'button');
        img.setAttribute('tabindex', '0');
        img.setAttribute('aria-label', 'Show full screen: ' + (img.getAttribute('alt') || 'picture'));
      });
    } catch (e) { /* never blocks a screen */ }
  }

  document.addEventListener('click', function (e) {
    if (!e.target || !e.target.closest || e.target.closest('#zoomView')) return;
    var ord = e.target.closest('[data-zoom-order]');
    if (ord) { e.preventDefault(); zoomOrder(getStop(ord.getAttribute('data-zoom-order'))); return; }
    var img = e.target.closest('img');
    if (zoomableImg(img)) { e.preventDefault(); zoomImage(img); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var t = document.activeElement;
    if (t && t.getAttribute && t.getAttribute('data-zoomable') === '1') { e.preventDefault(); zoomImage(t); }
  });
  window.addEventListener('popstate', function () { if (Zoom.isOpen()) Zoom.close(true); });

  document.addEventListener('click', function (e) {
    var target = e.target.closest ? e.target.closest('[data-act],[data-modal]') : null;
    if (!target) return;

    var modalAct = target.getAttribute('data-modal');
    var act = target.getAttribute('data-act');

    var tapKey = (modalAct ? 'modal|' + modalAct : 'act|' + act) + '|' +
      (target.getAttribute('data-id') || '') + '|' +
      (target.getAttribute('data-v') || target.getAttribute('data-n') || target.getAttribute('data-key') ||
       target.getAttribute('data-sec') || target.getAttribute('data-scenario') || target.getAttribute('data-obid') ||
       target.getAttribute('data-group') || target.getAttribute('data-step') || '');
    var now = Date.now();
    if (tapKey === lastTap.key && now - lastTap.at < 350) { e.preventDefault(); return; }
    lastTap = { key: tapKey, at: now };
    if (target.tagName === 'BUTTON' && !target.disabled) {
      target.disabled = true;
      setTimeout(function () { try { target.disabled = false; } catch (err) { /* node replaced by render */ } }, 600);
    }

    if (modalAct) {
      e.preventDefault();
      if (modalAct === 'confirm' && modalOnConfirm) modalOnConfirm();
      else if (modalAct === 'cancel' && modalOnCancel) modalOnCancel();
      else closeModal();
      return;
    }

    var fn = Actions[act];
    if (!fn) return;

    e.preventDefault();
    var d = {};
    for (var i = 0; i < target.attributes.length; i++) {
      var a = target.attributes[i];
      if (a.name.indexOf('data-') === 0) d[a.name.slice(5)] = a.value;
    }
    fn(d);

    /* 5.0D — the durability guarantee. Individual actions still save as they
       go, but relying on ~50 hand-written saveShift() calls means one missed
       call silently loses a delivery's work. Saving here as well makes it
       structural: no action can forget, whatever anyone adds later.
       Cheap (one small JSON write) and never allowed to break a delivery. */
    try { saveShift(); } catch (err) { /* writeJSON already warned the driver */ }
    try { sharedCheckpoint(checkpointTypeFor(act)); } catch (err) { /* never blocks */ }
  });

  el('backBtn').addEventListener('click', goBack);

  /* THE LOGO IS THE WAY HOME (5.0H.58, Phase 1).
   *
   * A driver who has wandered into SOP reference, the map, resources or
   * settings has no obvious way back to the one thing they are doing, and the
   * back arrow only helps if they remember how many screens deep they went.
   * Tapping the mark is what everybody already tries.
   *
   * IT IS DELIBERATELY NOT A data-act. The click delegation above ends every
   * action with saveShift() and a server checkpoint. Navigation is not work,
   * and a tap on a logo must not write a progress record, a route event, a
   * payment, a location fix or a learning observation. A direct listener, like
   * the back arrow's, touches none of that.
   *
   * AND IT NEVER LEAVES A CUSTOMER HALF-DONE. Mid-delivery the screen holds
   * the only copy of a decision the driver has made but not yet finished — so
   * from a stop that is under way it asks first, and the answer that leaves
   * the screen still throws nothing away: progress lives in `shift`, which is
   * already saved, and RESUME on the home screen brings them straight back. */
  var mark = el('appbarMark');
  if (mark) {
    mark.setAttribute('role', 'button');
    mark.setAttribute('tabindex', '0');
    mark.setAttribute('aria-label', 'Home');
    var goHomeFromLogo = function () {
      if (route.name === 'home') return;
      var s = midDeliveryStop();
      if (!s) { go('home'); return; }
      openModal({
        title: 'Go back to the main screen?',
        bodyHtml: '<p>You are part way through <strong>' + esc(s.name || 'this customer') +
          '</strong>. Nothing is lost — RESUME on the main screen brings you back to ' +
          'exactly this step.</p>',
        confirmLabel: 'GO TO MAIN SCREEN',
        cancelLabel: 'STAY HERE',
        onConfirm: function () { closeModal(); go('home'); }
      });
    };
    mark.addEventListener('click', goHomeFromLogo);
    mark.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHomeFromLogo(); }
    });
  }
  el('operatorBtn').addEventListener('click', function () { go('operator'); });
  var resBtn = el('resourcesBtn');
  if (resBtn) resBtn.addEventListener('click', function () { go('resources'); });
  el('outboxBtn').addEventListener('click', function () { go('outbox'); });
  el('modalBackdrop').addEventListener('click', function (e) {
    if (e.target === el('modalBackdrop')) closeModal();
  });
  document.addEventListener('keydown', function (e) {
    /* The full-screen viewer sits above everything, so Escape closes it first and only it. */
    if (e.key === 'Escape' && Zoom.isOpen()) { e.preventDefault(); Zoom.close(false); return; }
    if (e.key === 'Escape' && !el('modalBackdrop').hidden) closeModal();
    if (e.key === 'Enter' && document.activeElement && document.activeElement.id === 'opPinEntry') {
      e.preventDefault();
      if (Actions['op-unlock']) Actions['op-unlock']({});
    }
  });

  window.addEventListener('hashchange', render);

  /* A TAPPED ALERT WHOSE WINDOW COULD NOT BE MOVED (driver-push-1): the service worker asks the app to open the
     screen itself. An alert arriving while the app is open is a nudge to re-read the route now. */
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
      navigator.serviceWorker.addEventListener('message', function (ev) {
        var d = ev && ev.data;
        if (!d) return;
        if (d.type === 'hsf-open' && typeof d.hash === 'string' && d.hash.indexOf('#/') === 0) location.hash = d.hash;
        if (d.type === 'hsf-driver-alert' && window.HSF && HSF.shared && HSF.shared.sync) {
          try { HSF.shared.sync(); } catch (e) { /* the regular sync runs anyway */ }
        }
      });
    }
  } catch (e) { /* no service worker: no alerts either */ }

  /* =============================================================
     Service worker
     ============================================================= */

  function registerSW() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    /* v4.6: never let the HTTP cache serve a stale service worker — every
       deploy's SW byte change must reach phones on the next online launch. */
    return navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' })
      .catch(function () { return null; });
  }

  /* PREPARE FOR OFFLINE USE asks the WORKER to fill its own generation (FR1).
     The page used to open `self.HSF_CACHE` itself and `cache.add` into it,
     which from an out-of-date tab rebuilt a retired generation file by file. */
  function prepareOffline() {
    return registerSW().then(function () {
      if (!('caches' in window) || typeof self.HSF_offlineGeneration !== 'function') {
        return checkOfflineReady();
      }
      return self.HSF_offlineGeneration({ prepare: true })
        .then(applyGeneration).then(afterOfflineCheck, checkOfflineReady);
    });
  }

  /* =============================================================
     Init
     ============================================================= */

  /* =============================================================
     5.0F — boot that cannot end in a blank screen.

     The owner hit this on his iPhone: the installed app would open to nothing,
     and toggling Safari to Desktop and back was the only way through. A blank
     screen is what happens when anything in the boot path throws, because the
     main element stays empty. So: the shell renders from local files first,
     nothing on the network is allowed to hold up that render, and if boot does
     throw, the driver gets a screen that explains itself instead of white.
     ============================================================= */

  var bootInfo = {
    at: null,
    standalone: false,
    swController: false,
    cache: (typeof self !== 'undefined' && self.HSF_CACHE) || 'unknown',
    shellCached: null,
    error: null,
    renderedAt: null
  };

  function readBootInfo() {
    try {
      bootInfo.standalone = !!(window.matchMedia &&
        window.matchMedia('(display-mode: standalone)').matches) ||
        window.navigator.standalone === true;
      bootInfo.swController = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
    } catch (e) { /* diagnostics must never be the thing that breaks boot */ }
  }

  /* The last-resort screen. Deliberately built with plain DOM writes and no
     dependency on SOP data, settings, or anything else that may be the reason
     we are here in the first place. */
  function renderBootFailure(err) {
    bootInfo.error = (err && (err.message || String(err))) || 'Unknown startup error';
    try { writeJSON(BOOTLOG_KEY, { at: new Date().toISOString(), error: bootInfo.error }); } catch (e) {}
    try {
      var main = document.getElementById('main');
      if (!main) return;
      main.innerHTML =
        '<div class="card card--brand">' +
          '<h2 class="h">The app did not start</h2>' +
          '<p>Your route and your progress are still saved on this phone. ' +
            'Nothing has been lost.</p>' +
          '<p class="small muted">Try these in order:</p>' +
          '<button type="button" class="btn btn--primary btn--big" id="bootReload">RELOAD THE APP</button>' +
          '<button type="button" class="btn btn--dark" id="bootRepair">REPAIR AND RELOAD</button>' +
          '<p class="small muted">If it still will not start, call the Operator and read them ' +
            'the line below.</p>' +
          '<pre class="small" style="white-space:pre-wrap;word-break:break-word">' +
            esc(bootInfo.error) + '</pre>' +
        '</div>';
      var reload = document.getElementById('bootReload');
      if (reload) reload.addEventListener('click', function () { location.reload(); });
      var repair = document.getElementById('bootRepair');
      if (repair) repair.addEventListener('click', function () { repairAndReload(); });
    } catch (e) { /* nothing further we can do from here */ }
  }

  /* Clear the app's CODE caches and re-register, without touching the driver's
     route, progress, settings or pairing — those live in localStorage and are
     the one thing worth protecting. */
  function repairAndReload() {
    var done = function () { location.reload(); };
    try {
      if (!('caches' in window)) return done();
      caches.keys().then(function (keys) {
        return Promise.all(keys.map(function (k) { return caches.delete(k); }));
      }).then(function () {
        if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
          return navigator.serviceWorker.getRegistrations().then(function (rs) {
            return Promise.all(rs.map(function (r) { return r.unregister(); }));
          });
        }
      }).then(done, done);
      setTimeout(done, 4000);          // never hang on the repair itself
    } catch (e) { done(); }
  }

  function init() {
    bootInfo.at = new Date().toISOString();
    readBootInfo();

    /* STEP 1 — the local app, from local files, before anything else. */
    try {
      checkPkgRev();
      if (!location.hash) location.replace('#/' + (settings.configured ? 'home' : 'setup'));
      render();
      bootInfo.renderedAt = new Date().toISOString();
      /* Tell the inline boot guard in index.html to stand down. */
      try { if (window.__hsfBootOk) window.__hsfBootOk(); } catch (e) {}
      try { writeJSON(BOOTLOG_KEY, { at: bootInfo.at, error: null }); } catch (e) {}
    } catch (err) {
      renderBootFailure(err);
      return;                          // do not pile network work on top of a broken boot
    }

    /* STEP 1b — REPAIR ANYTHING THE LAST RUN BELIEVED BUT DID NOT KEEP.
       Before any network work, and before the driver can act on a screen that
       might be lying to him. */
    try { repairMilestones(); } catch (e) { /* never block a boot */ }

    /* STEP 2 — everything else is best effort and strictly after the render.
       None of it can stop a delivery, so none of it gets to stop the screen. */
    try {
      registerSW().then(function () {
        return checkOfflineReady();
      }).then(function (st) {
        try { bootInfo.shellCached = !!(st && st.ready); } catch (e) {}
        render();
      }).catch(function () { /* offline check is best effort */ });

      window.addEventListener('online', function () {
        checkOfflineReady().then(render).catch(function () {});
      });
      /* Losing signal has to redraw too, or the screen keeps saying "Offline
         ready" while the phone has nothing (5.0H.52, Part 20). */
      window.addEventListener('offline', function () {
        try { render(); } catch (e) { /* a redraw must never break the route */ }
      });

      /* COMING BACK TO THE PHONE RECOVERS THE TASK (5.0H.61).
       *
       * A delivery is mostly spent outside this app. The driver leaves for
       * Maps to drive there, Messages to send the ETA, Camera for the finished
       * photo, Messages again for the thank-you -- and the phone locks in his
       * pocket in between. Each of those is a return, and until now a return
       * put him wherever he happened to have been, which on a route list looks
       * exactly like "pick the next customer".
       *
       * WHAT THIS DELIBERATELY DOES NOT DO, because a helpful app that grabs
       * the screen is worse than one that sits still:
       *
       *   - it never navigates. It redraws, and the resume card does the
       *     talking. Yanking a driver to another screen while he is mid-tap is
       *     how you get a wrong tap.
       *   - it never interrupts typing or closes a sheet. `renderIfIdle`
       *     declines while a field is focused or a modal is open, which is why
       *     it is the call used here and not `render`.
       *   - it never applies a route update on its own. Sync reports; applying
       *     a change to a started route still needs a deliberate tap.
       *   - it needs no background sync and no network. Offline, the card is
       *     drawn from local state exactly the same way. */
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'visible') return;
        try {
          if (window.HSFApp && window.HSFApp.renderIfIdle) window.HSFApp.renderIfIdle();
        } catch (e) { /* coming back must never break a delivery */ }
        /* An online foreground launch is one of the moments a readiness
           receipt is worth refreshing — see reportPhoneReady. */
        reportPhoneReady('foreground');
      });

      /* SAY WHETHER THIS PHONE CAN DO SATURDAY, WITHOUT BEING ASKED (5.0H.62).
       *
       * "Prepare for offline use" was a button, which made readiness a thing a
       * teenager had to remember and a thing Harlan could only find out about
       * afterwards. The phone reports instead, at the moments its answer can
       * actually have changed. Silent, best-effort, and never in the way. */
      window.addEventListener('online', function () { reportPhoneReady('online'); });
      if (navigator.serviceWorker) {
        navigator.serviceWorker.addEventListener('controllerchange', function () {
          /* A new worker just took over, so the answer to OFFLINE READY has
             changed: it is about that worker's generation now (FR1). */
          checkOfflineReady().then(function () { renderIfIdleSafe(); }).catch(function () {});
          reportPhoneReady('controllerchange');
        });
      }
      setTimeout(function () { reportPhoneReady('boot'); }, 4000);
      setTimeout(loadUnresolvedDays, 2500);
    } catch (e) { /* a failure out here must not undo a good render */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  /* A throw from anywhere else during startup — a script that arrived damaged,
     a module that failed to parse — still ends up somewhere honest. */
  window.addEventListener('error', function (e) {
    if (bootInfo.renderedAt) return;                 // already up; not a boot failure
    renderBootFailure((e && e.error) || (e && e.message) || 'Script error');
  });

})();
