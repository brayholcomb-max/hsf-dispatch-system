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
  /* TWO KINDS OF WOOD (wood-type-1, owner 2026-10-24). A stop from the server carries its
     revision's packages and wood counts (woodPricing) and its wood (woodType). The packages it is
     priced and counted with are Pricing.packagesForWood(packages, woodCounts, wood) — the same call
     and the same inputs as the server's priceStop / priceCountedCustom (LD-6), so a counted Mexican
     custom stop is the same dollars on the phone and in the books. Before this, the phone priced every
     server stop from its OWN settings (the shipped 210 / 70 / 20), whatever revision it was approved
     under. A stop without woodPricing (an older server, a stop added on the phone) is unchanged. */
  function woodNorm(v) {
    var w = String(v || '').toUpperCase();
    return w === 'MEXICAN' || w === 'NORMAL' ? w : '';
  }
  /* No wood said anywhere = SECONDARY (price-calc-1, owner 2026-11-08 / 11-13); pricing.js holds the one value. */
  var DEFAULT_WOOD = (Pricing && Pricing.DEFAULT_WOOD_TYPE) || 'MEXICAN';
  /* WHICH WOOD THIS STOP IS NOW (wood-at-barn-1, owner 2026-10-24 9:40 PM: the driver says, at the barn, which wood
     he loaded). A custom stop's own answer at the door wins; else the answer for the stop's LOAD at the barn; else
     the wood the stop came with (approval's, or the driver's once HSF has it). The count target, the door's piece
     target and the price of a counted custom stop all follow it. Package prices never change with the wood. */
  function stopWood(s) {
    if (!s) return '';
    if (s.pkg === 'CUSTOM' && s.flow && s.flow.woodChosen) return woodNorm(s.woodType);
    /* wood-early-1 (owner 2026-10-26): the wood he said he is stacking, at the door, before any count. */
    if (s.flow && woodNorm(s.flow.woodDoor)) return woodNorm(s.flow.woodDoor);
    return loadWoodOf(stopLoad(s)) || woodNorm(s.woodType);
  }
  /* The wood the approved plan (and its barn count target) was worked out in. */
  function approvedWoodOf(s) {
    return woodNorm(s && s.approvedWood) || woodNorm(s && s.woodType) || DEFAULT_WOOD;
  }
  /* The driver's answer for load n at the barn, or '' (never read through loadState, which creates rows). */
  function loadWoodOf(n) {
    var L = (typeof shift === 'object' && shift && shift.loads) || null;
    var st = L ? L[String(n)] : null;
    return st ? woodNorm(st.wood) : '';
  }
  function stopWoodMatters(s) {
    return !!(s && s.woodPricing && s.woodPricing.packages && s.woodPricing.woodMatters);
  }
  function stdPk(s) {
    if (s && s.woodPricing && s.woodPricing.packages) {
      return Pricing.packagesForWood(s.woodPricing.packages, s.woodPricing.woodCounts || null, stopWood(s) || DEFAULT_WOOD);
    }
    return (s && s.std && s.std.packages) ? s.std.packages : settings.packages;
  }
  /* THE WORDS A DRIVER OR CUSTOMER SEES (pay-wood-1, owner 2026-10-25): never "Mexican wood". The second wood is
     "Secondary wood"; the stored value stays MEXICAN so every record, event and revision reads as before. */
  var WOOD_WORDS = { MEXICAN: 'Secondary wood', NORMAL: 'Normal wood' };
  var WOOD_HINT = { MEXICAN: 'bigger pieces', NORMAL: '' };
  /* NOT SURE WHICH WOOD? CALL BRAY (wood-early-1, owner 2026-10-26). Under the secondary wood choice on every wood
     question (the barn, the door, the custom count). Bray's number is never in this file: it comes with the route
     from the Operator's Help (operator_settings owners.bray_phone, route.owner_contact). Until it is saved there,
     the phone's own owner number (Settings, the Help page's "Call the owner") is offered instead. */
  function woodCallHtml() {
    var c = routeShape().ownerContact || null;
    var bray = c && telDigits(c.phone) ? String(c.phone) : '';
    var phone = bray || settings.operatorPhone || '';
    var words = bray ? 'Not sure which wood? Call Bray.' : 'Not sure which wood? Call the owner.';
    var call = phone ? phoneAction(esc(words), phone, 'btn--quiet rd-text rd-wood-call') : '';
    return '<div class="rd-wood-help" data-wood-help="' + (bray ? 'BRAY' : (phone ? 'OWNER' : 'NONE')) + '">' +
      (call || '<p class="rd-sub">' + esc(words) + '</p>') + '</div>';
  }
  /* The wood's name on a choice button, its hint ("bigger pieces") under it; block spans, never <br> in a flex button. */
  function woodBtnName(w) {
    return '<span class="rd-wood-name">' + esc(WOOD_WORDS[w]) + '</span>' +
      (WOOD_HINT[w] ? '<span class="small rd-wood-hint">(' + esc(WOOD_HINT[w]) + ')</span>' : '');
  }
  /* The packages of a stop in one wood (the same call stdPk makes). */
  function pkForWood(s, w) {
    return Pricing.packagesForWood(s.woodPricing.packages, s.woodPricing.woodCounts || null, w);
  }
  /* THE WOOD PRICING WHEN NO STOP BROUGHT ONE (wood-practice-1, owner 2026-10-30, training a new driver: "there is no
     way to choose the wood" in Practice or in Help's custom counter). A stop built on the phone (every Practice stop)
     and the counter have no server woodPricing, so stopWoodMatters was false and the wood was never asked. They take
     the revision a real route on this phone came with (the highest one that knows both woods; the real shift, even
     while Practice is on), else this phone's packages with the built-in secondary counts (SOP.WOOD_COUNT_DEFAULTS,
     the same as the server's). Same shape as driver-sync's seed, so every wood helper reads it unchanged. */
  /* THE ACTIVE REVISION, NOT THE OLDEST ROUTE ON THE PHONE (price-calc-1, owner Bray 2026-11-13: "In practice mode
     ... the order calculator ... I'm seeing the OLD pricing"). This took the highest revision any stop of the real
     shift carried, so a phone still holding last weekend's route (every stop stamped rev 8, $295 / $109 / $39) priced
     Help's calculator and every Practice stop at the old list after the 11/9 change. A stop keeps its own revision
     (an honored old quote stays old); the calculator and Practice price from the newest list the phone knows:
       1. the server's ACTIVE revision, saved from the last route check (settings.liveStandards, route or no route)
       2. a revision a real stop came with, only when it is NEWER than (1) (a route synced after the last check)
       3. this phone's packages (sop-data.js, the 11/9 list) with the built-in secondary counts, as revision
          SOP.STANDARDS_SHIPPED_REV, so a stale route older than the shipped list never wins over it. */
  function liveStandardsOk(wp) {
    return !!(wp && wp.packages && wp.packages.FRESHMAN && wp.packages.SOPHOMORE && wp.packages.JUNIOR &&
      isFinite(Number(wp.rev)) && Number(wp.rev) > 0);
  }
  function setLiveStandards(wp) {
    if (!liveStandardsOk(wp)) return false;
    var next = { rev: Number(wp.rev), packages: JSON.parse(JSON.stringify(wp.packages)),
      woodCounts: wp.woodCounts ? JSON.parse(JSON.stringify(wp.woodCounts)) : null,
      woodMatters: wp.woodMatters === true, at: Date.now() };
    var cur = settings.liveStandards;
    var same = cur && JSON.stringify([cur.rev, cur.packages, cur.woodCounts, cur.woodMatters]) ===
      JSON.stringify([next.rev, next.packages, next.woodCounts, next.woodMatters]);
    settings.liveStandards = next;
    saveSettings();
    if (!same) refreshPracticeWoodPricing();
    return true;
  }
  function phoneWoodPricing() {
    var counts = SOP.WOOD_COUNT_DEFAULTS || null;
    var packages = JSON.parse(JSON.stringify(settings.packages || SOP.PACKAGE_DEFAULTS));
    var best = { rev: Number(SOP.STANDARDS_SHIPPED_REV) || settings.pkgRev || 1, packages: packages, woodCounts: counts,
      woodMatters: !!counts && Pricing.woodMatters(packages, counts), source: 'PHONE' };
    var live = settings.liveStandards;
    if (liveStandardsOk(live) && Number(live.rev) >= Number(best.rev)) {
      best = { rev: Number(live.rev), packages: live.packages, woodCounts: live.woodCounts || null,
        woodMatters: live.woodMatters === true, source: 'HSF' };
    }
    ((realShift && realShift.stops) || []).forEach(function (s) {
      if (stopWoodMatters(s) && Number(s.woodPricing.rev) > Number(best.rev)) {
        best = { rev: Number(s.woodPricing.rev), packages: s.woodPricing.packages, woodCounts: s.woodPricing.woodCounts || null,
          woodMatters: true, source: 'ROUTE' };
      }
    });
    return JSON.parse(JSON.stringify(best));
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
  /* THE ONE VENMO (pay-later-1, owner 2026-11-07): venmo.com/u/HighSchoolFirewood, used with a customer on 11/2. It is the
     same account as the code this app shows: assets/img/qr-venmo.png decodes to venmo.com/code with the account id that ends 137175 (see HSF_STATE_CURRENT),
     and the public profile venmo.com/u/HighSchoolFirewood carries that same id (checked 11/7). The profile's display
     name is the owner's own (Bray Holcomb), so a customer sees that name on the payment. */
  var OFFICIAL_VENMO_HANDLE = '@HighSchoolFirewood';
  /* It stays a personal account named "Bray Holcomb" (owner 11/7: no business account; renaming a personal profile
     risks the account), so wherever Venmo is offered the customer is told whose name they will see. */
  var VENMO_NAME_NOTE = '(Venmo shows it as Bray Holcomb, our owner)';
  var ZELLE_BUSINESS_NAME = 'HIGH SCHOOL FIREWOOD LLC';
  /* THE ONLY ZELLE RECIPIENT (pay-wood-1, owner 2026-10-25). HSF's texting number (our phone number) is a VoIP line
     Chase refuses as a Zelle ID: a customer who sends Zelle to it sees "pending" and the bank cancels it after 14
     days. Every screen and text that says where to send Zelle says this email, whatever an older phone saved in
     Settings (that field used to invite a mobile number too, and is no longer editable). */
  function zelleRecipient() { return OFFICIAL_ZELLE_EMAIL; }

  /* Default operator number. Editable in Settings if the operator changes. */
  var DEFAULT_OPERATOR_PHONE = '(404) 555-0188';

  /* Shown under Settings so the owner can confirm which build a phone runs. */
  var APP_BUILD = 'Driver build 4.52.0';
  /* THE JUNIOR SPEED GOAL (live-dispatch-1, owner 11/7: "Junior time is too long, especially unloading"). Coaching only:
     the stop screen shows it with the minutes since PARKED; the planner never reads it. Same number as
     functions/_lib/junior-goal.mjs (tests/backend/live-dispatch.test.mjs holds them equal). */
  var JUNIOR_GOAL_MINUTES = 50;
  /* Release card (Settings → About) — the owner's on-phone check that a
     deployment actually reached this phone. Short by design: build, cache,
     release label. Update together with the cache name and the SW marker. */
  var APP_RELEASE = 'ONE DRIVER TRUTH — SEP 12';

  function defaultSettings() {
    return {
      configured: false,
      settingsVersion: 4,
      driverName: '',
      operatorName: 'Operator',
      operatorPhone: DEFAULT_OPERATOR_PHONE,
      zelleRecipient: OFFICIAL_ZELLE_EMAIL,
      venmoHandle: OFFICIAL_VENMO_HANDLE,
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
  /* price-calc-1: the list is HSF's active revision (phoneWoodPricing), and the counts are SECONDARY wood's (the
     default, owner 2026-11-08) with normal wood's beside them; it read this phone's own Settings and normal counts. */
  function standardsHtml() {
    var wp = phoneWoodPricing();
    var p = wp.packages;
    var sec = wp.woodMatters ? Pricing.packagesForWood(p, wp.woodCounts || null, 'MEXICAN') : null;
    var cnt = function (k) {
      return sec && Number(sec[k].count) !== Number(p[k].count)
        ? sec[k].count + ' secondary (' + p[k].count + ' normal)' : String(p[k].count);
    };
    return '<div class="note note--info small" data-standards-rev="' + esc(String(wp.rev)) + '">' +
      '<strong>Active standards (rev ' + esc(String(wp.rev)) + '):</strong> ' +
      'Freshman ' + cnt('FRESHMAN') + ' pc / $' + esc(money(p.FRESHMAN.price)) +
      ' · Sophomore ~' + cnt('SOPHOMORE') + ' pc / $' + esc(money(p.SOPHOMORE.price)) +
      ' · Junior ~' + cnt('JUNIOR') + ' pc / $' + esc(money(p.JUNIOR.price)) +
      ' · Senior = a little more than 3 Juniors in 3 deliveries (' + Pricing.seniorTotalCount(sec || p) + ' pc / $' + esc(money(fromCents(seniorPriceCentsNow()))) + ')' +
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
    /* v4, THE NEW PRICE LIST (price-change-1, owner 2026-11-09: $49 / $145 / $345). A phone that still holds the list it
       was installed with ($39 / $109 / $295, SOP.PACKAGE_PRICES_BEFORE) takes the new one, price by price; a price somebody
       typed in Settings is never touched, and counts are never touched. Real stops never read these (they carry HSF's
       revision); Practice, Help's custom counter and the standards line do. */
    if (storedVersion < 4) {
      var before = SOP.PACKAGE_PRICES_BEFORE || {};
      Object.keys(before).forEach(function (k) {
        var p = s.packages && s.packages[k];
        if (p && Number(p.price) === Number(before[k]) && d.packages[k]) p.price = d.packages[k].price;
      });
      s.settingsVersion = 4;
      writeJSON(SETTINGS_KEY, s);
    }
    /* pay-wood-1: the one Zelle recipient. An older phone may have saved the texting number here. */
    if (s.zelleRecipient !== OFFICIAL_ZELLE_EMAIL) { s.zelleRecipient = OFFICIAL_ZELLE_EMAIL; writeJSON(SETTINGS_KEY, s); }
    /* pay-later-1: the one Venmo, the same way. Phones saved before this build hold a blank handle (the old default),
       which left the pay link Zelle only; a typed handle could send a customer to somebody else's account. */
    if (s.venmoHandle !== OFFICIAL_VENMO_HANDLE) { s.venmoHandle = OFFICIAL_VENMO_HANDLE; writeJSON(SETTINGS_KEY, s); }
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
      calcWood: '',         // wood-practice-1: NORMAL | MEXICAN, '' until he taps one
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
  /* A PRACTICE SESSION LEFT OPEN ON AN OLD LIST (price-calc-1). Practice stops are built with the price list of the
     moment (pStop -> phoneWoodPricing), and a session stays open across app updates, so a stop built before 11/9, or
     before wood-practice-1 gave practice stops a woodPricing at all (no wood question, the phone's own old list),
     kept teaching old prices. Every practice stop not yet finished takes today's list when it is older, and a stop
     with no wood is secondary. Real stops are never touched. */
  function refreshPracticeWoodPricing() {
    if (!practiceState || !practiceState.active || !practiceState.shift) return false;
    var wp = phoneWoodPricing(), changed = false;
    (practiceState.shift.stops || []).forEach(function (s) {
      if (!s || s.status === 'COMPLETE' || (s.flow && s.flow.customFinal)) return;
      var cur = s.woodPricing;
      if (!cur || !cur.packages || !(Number(cur.rev) >= Number(wp.rev))) {
        /* A package stop's amount follows only while it is still the old list's own price for that package. */
        var oldPk = (cur && cur.packages) || (s.std && s.std.packages) || null;
        var priceIn = function (pk) {
          if (!pk || !pk[s.pkg]) return null;
          var c = toCents(pk[s.pkg].price);
          return s.service === 'DUMPED' ? dumpedTotalCents(c) : c;
        };
        var was = priceIn(oldPk), now = priceIn(wp.packages);
        if (was !== null && now !== null && toCents(parseMoney(s.amountDue)) === was) s.amountDue = money(fromCents(now));
        s.woodPricing = JSON.parse(JSON.stringify(wp));
        changed = true;
      }
      if (!woodNorm(s.woodType)) { s.woodType = DEFAULT_WOOD; changed = true; }
    });
    if (changed) savePractice();
    return changed;
  }
  refreshPracticeWoodPricing();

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
        '<p class="small muted">Only answer YES if you watched it actually send.</p>',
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
  /* THE COMPLETE PAYLOAD, ONE SHAPE (driver-close-1): FINISH STOP sends it, and the refused close's DELIVERED sends the
     same facts again when the first never reached HSF (with late_confirm added there, and no time made up). */
  function completeEventPayload(s) {
    return withDoorCustom(s, withExtraWork(s, {
      pkg: pkgLabel(s), service: s.service, at_door_dump: !!s.atDoorDump,
      pieces: stopTotalPieces(s),
      custom_pieces: s.pkg === 'CUSTOM' ? stopTotalPieces(s) : null,
      wood_type: stopWood(s) || null,
      /* wood-early-1: DOOR when he said the wood at the door before stacking. */
      wood_said: s.flow && woodNorm(s.flow.woodDoor) ? 'DOOR' : null,
      count_basis: s.pkg === 'CUSTOM' ? (s.flow.finalBy || null) : null,
      issue: String(s.result.issue || '').trim() || 'NONE',
      service_started_at: s.flow.serviceStartedAt || null,
      completed_at: s.result.completedAt || null,
      photo_sent: !!s.flow.photoSent
      /* extra-work-hourly-1: the same minutes again (withExtraWork), so a completion that arrives alone still books them. */
    }));
  }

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
    var res = sharedMirror('DELIVERED', s, withDoorCustom(s, {
      pieces: stopTotalPieces(s),
      pkg: pkgLabel(s),
      service: s.service,
      /* LD-6: the server prices the count with the service recorded here. */
      at_door_dump: !!s.atDoorDump,
      custom_pieces: s.pkg === 'CUSTOM' ? stopTotalPieces(s) : null,
      /* wood-type-1: the wood the count was priced with here; the server prices it with the same. */
      wood_type: stopWood(s) || null,
      /* wood-early-1: DOOR when he said the wood at the door before stacking. */
      wood_said: s.flow && woodNorm(s.flow.woodDoor) ? 'DOOR' : null,
      /* What ended the fill (0082): SPACE_FULL is the driver's judgement, never a customer's
         approval; CUSTOMER_SAID_STOP is the customer. */
      count_basis: s.pkg === 'CUSTOM' ? (s.flow.finalBy || null) : null,
      /* Facts known at this moment only. Payment is not one of them. */
      counted_loads: (s.flow.loads || []).length,
      at: new Date(at).toISOString()
    }), { eventId: milestoneEventId(s, 'DELIVERED') });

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
    return withSplit(s, withDoorCustom(s, withPayLater(s, withExtraWork(s, {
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
      at_door_dump: !!s.atDoorDump,
      /* wood-type-1: and the wood (Mexican or normal) it was counted as. */
      wood_type: stopWood(s) || null
    }))));
  }
  /* split-pay-1: the ways as he typed them (tip included) and the tip once; the server runs the same split rule. */
  function withSplit(s, payload) {
    if (!isSplitPay(s)) return payload;
    var sp = splitOf(s);
    payload.method = 'SPLIT';
    payload.parts = sp.parts.map(function (p) { return { method: p.method, gross_cents: p.gross_cents }; });
    payload.verified_amount_cents = sp.amount_cents;
    payload.tip_cents = sp.tip_cents;
    return payload;
  }
  /* PAY LATER (pay-later-1, owner 2026-11-07: Alton Hixon's customer was not home and he "couldn't select an option that
     said they didn't pay"). Still the method UNPAID, so nothing anywhere counts it as paid; the payment says WHY, so the
     owners read "not home, will pay later" and the money texts know the driver asks how they would like to pay. Only on
     such a stop, so a payment recorded by an older build compares equal and sends no correction. */
  /* CHANGED TO CUSTOM AT THE DOOR (move-stop-1, owner 11/22; Pagett, Sunday 11/22: a package switched to Custom at the
     door was booked at the old order's $490 and raised PAYMENT_MISMATCH, because the server reprices a count only on an
     order that is CUSTOM in HSF and this order still said MIXED). Every payload that carries the count says so, and the
     server prices that count the way this phone does. Only on such a stop, so every other payload is unchanged. */
  function changedToCustomAtDoor(s) {
    var c = s && s.change;
    return !!(s && s.pkg === 'CUSTOM' && c && c.status === 'RECORDED' && c.newPkg === 'CUSTOM' &&
      c.original && c.original.pkg && c.original.pkg !== 'CUSTOM');
  }
  function withDoorCustom(s, payload) {
    if (changedToCustomAtDoor(s)) payload.custom_at_door = true;
    return payload;
  }
  function withPayLater(s, payload) {
    if (s && s.result && s.result.payLater && payload.method === 'UNPAID') {
      payload.pay_later = true;
      payload.payment_state = 'PAY_LATER';
      payload.unpaid_reason = 'NOT_HOME_PAY_LATER';
    }
    return payload;
  }
  function isPayLater(s) {
    return !!(s && s.result && s.result.payLater && s.result.payMethod === 'UNPAID' && paymentDue(s));
  }
  /* extra-work-hourly-1: the extra work's minutes, timed here; the server books rate x minutes, as the phone did. Only on
     a stop that HAS extra work, so a payment recorded by an older build compares equal and sends no correction. */
  function withExtraWork(s, payload) {
    if (!stopExtraWork(s)) return payload;
    payload.extra_work_minutes = stopExtraMinutes(s);
    payload.extra_work_source = stopExtraMinutes(s) !== null ? stopExtraSource(s) : null;
    payload.extra_work_cents = stopExtraCents(s);
    return payload;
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
          var r = sharedMirror('DELIVERED', s, withDoorCustom(s, {
            pieces: stopTotalPieces(s), pkg: pkgLabel(s), service: s.service,
            at_door_dump: !!s.atDoorDump,
            custom_pieces: s.pkg === 'CUSTOM' ? stopTotalPieces(s) : null,
            wood_type: stopWood(s) || null,
            /* wood-early-1: DOOR when he said the wood at the door before stacking. */
            wood_said: s.flow && woodNorm(s.flow.woodDoor) ? 'DOOR' : null,
            count_basis: s.pkg === 'CUSTOM' ? (s.flow.finalBy || null) : null,
            counted_loads: (s.flow.loads || []).length,
            at: new Date(s.flow.deliveredRecordedAt).toISOString()
          }), { eventId: did });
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
  function sharedLoadEvent(loadIndex, event, note, je, count, miss, wood, seq) {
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
          cause: miss ? miss.cause : null,
          /* WOOD_LOADED / LOAD_CONFIRMED (wood-at-barn-1): which wood is on the truck, and which answer this is. */
          woodType: wood ? wood.wood : null,
          woodSeq: wood && wood.seq ? wood.seq : null,
          /* driver-undo-1: LOAD READY taken back (LOAD_REOPENED) and said again: each is its own fact. */
          seq: seq ? seq : null });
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
        /* split-pay-1: the ways he typed, so a restored phone still has them. */
        if (s.result && s.result.payMethod === 'SPLIT') {
          state.split = { cash: s.result.splitCash || '', check: s.result.splitCheck || '', venmo: s.result.splitVenmo || '',
            zelle: s.result.splitZelle || '', tip: s.result.tipAmount || '' };
        }
        state.pay_later = !!(s.result && s.result.payLater);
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
      /* split-pay-1: what they handed over each way, when they paid two ways. */
      splitCash: '', splitCheck: '', splitVenmo: '', splitZelle: '',
      payerName: '',
      tipAmount: '',       // personal driver tip - NOT HSF revenue, excluded from all totals
      reviewDetail: '',    // SCANNED | NEEDS_LINK | NO_COMMIT
      conversationTopic: '',
      zelleNameConfirmed: false,
      payLater: false,     // pay-later-1: UNPAID because the customer was not home / will pay later (still owed, never paid)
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
    /* split-pay-1: what FINISH DAY lists to hand over (read-only), for the browser suite. */
    handoverMoney: function () { return handoverMoney(); },
    /* Read by the shared layer when it opens a location-sharing session: the
       route being worked, and whether this is a practice run whose evidence
       must never reach the business model. */
    routeShape: function () { return routeShape(); },
    /* Used only by the tutorial browser suite, to drive the REAL launch adapter
       rather than a copy of it. It cannot reach a production stop: it reads the
       current practice shift and nothing else. */
    lastSmsUrl: function () { return lastSmsUrl; },
    clearSmsForTest: function () { lastSmsUrl = null; },
    /* The pages a stop would have (driver-parity suite): read only. */
    stepSequenceForTest: function (s) { return s ? stepSequence(s) : null; },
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
    /* price-calc-1: the server's ACTIVE standards revision, handed over on every route check (route or no route). */
    setLiveStandards: function (wp) { return setLiveStandards(wp); },
    /* Read by the calculator suite: the price list Help's Order calculator and Practice use now. */
    phoneWoodPricingForTest: function () { return phoneWoodPricing(); },
    /* Read by the shared layer when it builds the readiness receipt: did this driver tick what he
       brings for that date (night-before ticks for the date, or a finished setup)? */
    gearConfirmed: function (date) { return gearConfirmedFor(date); },
    newStop: function () { return newStop(); },
    replaceStops: function (stops, sharedRoute, opts) {
      /* A NEW ROUTE AFTER A CLOSED DAY STARTS CLEAN (driver-walkthrough-fixes-1). The old day's return, close-out
         ticks and barn loads belong to that day: carried onto the next route they would answer its Finish the day
         and its LOAD READY before anything happened. The close record, the outbox and unsent events have their
         own storage and are untouched. */
      var prevRoute = sharedRouteId();
      var nextRoute = sharedRoute ? (sharedRoute.route_id || sharedRoute.routeId || '') : '';
      var prevClosed = false;
      try { prevClosed = !!(prevRoute && dayClose().closed); } catch (e) { prevClosed = false; }
      /* ...and so does a new day that replaced an earlier one for any other reason (stale-route-1: closed on HSF,
         every stop done, nothing started, or the driver's "Get today's route"). */
      if ((prevClosed || (opts && opts.newDay)) && nextRoute && nextRoute !== prevRoute) {
        shift.loads = {};
        shift.returnConfirmedAt = null; shift.returnKind = ''; shift.returnLabel = '';
        shift.endedAt = null; shift.endChecklist = {};
        shift.reviewsExpectedOverride = ''; shift.extraIssues = '';
        shift.startRouteSent = false; shift.startChecklist = {};
        shift.startedAt = null; shift.startedDay = null; shift.manualMode = false;
        shift.finishCashAt = null; shift.finishCashHow = ''; shift.finishCashCents = 0; shift.cashTextedAt = null;
        shift.finishGear = {}; shift.finishGearAt = null; shift.endClock = ''; shift.endReason = '';
        shift.loadCheck = { loads: [], adj: 0, reported: false, skipped: false };
        /* move-stop-1: the old day's left-open stops, moved-away notices and seen marks go with it. */
        shift.leaveOpen = null; shift.movedAwayNotice = []; shift.officeSeen = {};
      }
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
    /* price-photo-1: driver-shared's photo queue says HSF has a stack photo. */
    stackPhotoSent: function (rec) { stackPhotoSent(rec); },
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
      if (st.split && typeof st.split === 'object') {
        r.splitCash = st.split.cash || ''; r.splitCheck = st.split.check || ''; r.splitVenmo = st.split.venmo || '';
        r.splitZelle = st.split.zelle || ''; if (st.split.tip) r.tipAmount = st.split.tip;
        splitSyncAmount(stop);
      }
      if (st.pay_later) r.payLater = true;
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
      /* wood-type-1: the stop's wood and its revision's package list, from the server (driver-sync). */
      woodType: '',
      woodPricing: null,
      payMethodKnown: '',
      /* WHERE THE MAP BUTTONS GO (address-truth-1): { lat, lng, label } for an address verified on the map, or null. */
      navPoint: null,
      /* order-photos-1: the order's notes / placement changed after approval (or null), and the customer's photos. */
      liveUpdate: null,
      orderPhotos: [],
      /* extra-work-hourly-1: the order's extra work by the hour (driver-sync extraWorkSeed), or null. */
      extraWork: null,
      /* price-photo-1: an owner-set total and the pieces it covers ({ cents, pieces }, driver-sync agreedPriceSeed), or null. */
      agreedPrice: null,
      reviewStatus: '',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
      /* review-status-1: 'REVIEWED' | 'NOT_YET' | null from the server (driver-sync reviewKnownSeed); null shows no line. */
      reviewKnown: null,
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

  /* A CUSTOM STOP IS ONE STACK, ONE COUNTER (move-stop-1; Pagett, Sunday 11/22). The Custom counter is section 0 only
     (rd-count-done), so a package switched to Custom at the door priced pieces still sitting in its old sections that
     no screen showed: $476.53 for 221 when he could see 166 ($357.94). applyOrderChange folds them into section 0 at
     the switch; here a CUSTOM stop reads section 0 alone, so the price is always the number on the screen. */
  function stopTotalPieces(s) {
    if (s && s.pkg === 'CUSTOM') return stopSectionTotal(s, 0);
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
  /* ---------- ON TIME AT THE BARN (on-time-1, owner 2026-11-06) ----------
     "We need to make it so the drivers have to be more on time." On the route's own day, before he has started, Home says
     how long until the barn time he was told ("In 25 min", "12 min past your barn time"), and one quiet button, I'm
     running late, asks how many minutes he needs and tells HSF. Checking in is what he already does at the barn (the
     moisture meter, or loading load 1): that tap is the arrival HSF times, so the button goes away once he has made it. */
  function bizNowMin(at) {
    try {
      var hm = String(HSFBusinessDate.clock(at)).split(':');
      var h = Number(hm[0]) % 24, m = Number(hm[1]);
      return isFinite(h) && isFinite(m) ? h * 60 + m : null;
    } catch (e) { return null; }
  }
  function barnCountdown(by) {
    var now = bizNowMin();
    if (by === null || by === undefined || now === null) return null;
    var d = by - now;
    var hm = function (n) { return n >= 60 ? Math.floor(n / 60) + ' h' + (n % 60 ? ' ' + (n % 60) + ' min' : '') : n + ' min'; };
    if (d > 0) return { min: d, late: false, words: 'In ' + hm(d) };
    if (d === 0) return { min: 0, late: false, words: 'Now' };
    return { min: d, late: true, words: hm(-d) + ' past your barn time' };
  }
  /* I'M AT THE BARN (barn-checkin-1, owner 2026-11-22: "these guys need to login when they get to the barn"). His own
     check-in for the held route's day on this phone (driver-shared.mjs keeps it first, then sends it), or null. */
  function myBarnCheckin() {
    try {
      var d = heldRouteDate() || bizToday();
      return (window.HSF && HSF.shared && HSF.shared.checkinFor) ? HSF.shared.checkinFor(d) : null;
    } catch (e) { return null; }
  }
  /* The check-in is asked on the route's own morning, before anything else, until he has tapped it or the truck has
     left. Never in practice or preview, never for a day ahead, never for a hand-entered day. */
  function needsBarnCheckin() {
    if (practiceState.active || previewMode() || shift.manualMode) return false;
    var d = heldRouteDate();
    if (!d || d !== bizToday()) return false;
    if (myBarnCheckin()) return false;
    if (shift.startRouteSent) return false;
    try { if (loadState(1).leftBarnAt) return false; } catch (e) { /* no loads */ }
    return true;
  }
  function checkinLineHtml() {
    var c = myBarnCheckin();
    if (!c) return '';
    if (c.verdict === 'OFF_SITE') {
      return '<div class="note note--warn" data-checked-in="OFF_SITE"><strong>Checked in ' + esc(fmtClock(c.at)) +
        ', but your phone was not at the barn.</strong> HSF sees where your phone was. Load as usual.</div>';
    }
    return '<p class="rd-sub" data-checked-in="' + esc(c.verdict || (c.synced ? 'SENT' : 'ON_PHONE')) + '">Checked in at the barn ' +
      esc(fmtClock(c.at)) + (c.synced ? '' : ' (sends when you have signal)') + '.</p>';
  }
  /* He is at the barn as far as this phone knows: he checked in, the route started, load 1 begun, or the moisture meter
     ticked today. */
  function barnCheckedIn() {
    if (myBarnCheckin()) return true;
    if (shift.startedAt) return true;
    try { var l1 = loadState(1); if (l1.startedAt || l1.confirmedAt || l1.leftBarnAt) return true; } catch (e) { /* no loads */ }
    try {
      var rd = departureListOn() ? readinessData() : null;
      var mm = rd && (rd.items || []).filter(function (i) { return i.key === 'MOISTURE_METER'; })[0];
      if (mm && departureAnswered(mm)) return true;
    } catch (e) { /* no list */ }
    return false;
  }
  function lateSaid(date) {
    try { return (window.HSF && HSF.shared && HSF.shared.lateReportFor) ? HSF.shared.lateReportFor(date) : null; } catch (e) { return null; }
  }
  var LATE_ETA_CHOICES = [10, 15, 20, 30, 45, 60, 90];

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
     server said last: being planned, none, or could not ask.
     MR. ASHCROFT, NEVER "LYLE" (owner 2026-10-30): the drivers are high schoolers and call him Mr. Ashcroft, so every
     sentence on this phone does too. Customer texts still sign as Lyle (sender-identity.mjs). */
  function routeMissingWords(truth) {
    if (truth.server === 'DRAFT') return 'Mr. Ashcroft has not sent your route yet. It is still being planned.';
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
    /* price-photo-1: an agreed price on a fill-my-space order is the price, whatever the count. */
    if (isFillStop(s) && !customCountFinal(s) && !s.agreedPrice) return 'price from the actual count';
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
    /* price-calc-1: in the stop's own wood and revision (stdPk), never the phone's normal-wood Settings. */
    var pk = stdPk(stop);
    if (seniorPiecesOf(stop)) return seniorPiecesOf(stop);
    return stopLines(stop).reduce(function (n, l) {
      var per = l.package === 'CUSTOM'
        ? (Number(l.customPieces) || 0)
        : pkgTargetCount(l.package, pk);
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
  /* ONE SENIOR DELIVERY IS ITS OWN COUNT (loading-clarity-1, owner 2026-11-24): 165 pieces from the SENIOR pile, sent
     with the stop (seniorDelivery.pieces), never its Junior line's 160 and never the whole Senior. Null otherwise. */
  function seniorPiecesOf(stop) {
    var d = stop && stop.seniorDelivery;
    return d && Number(d.pieces) > 0 ? Number(d.pieces) : null;
  }
  function seniorWords(stop) {
    var d = stop && stop.seniorDelivery;
    if (!d) return '';
    return 'Senior delivery' + (d.load ? ' ' + d.load + ' of ' + (d.of || 3) : '') +
      (seniorPiecesOf(stop) ? ' \u2014 ' + seniorPiecesOf(stop) + ' pieces from the SENIOR pile' : ' \u2014 from the SENIOR pile');
  }
  function stopTargetCount(stop, pkgs) {
    if (seniorPiecesOf(stop)) return seniorPiecesOf(stop);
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
  /* ONE CUSTOMER, ONE STACK (stack-count-fix-1, owner Bray 2026-11-22; Ansel at Mr. Chilcott's, 1 Junior +
     1 Sophomore in secondary wood: "about 2 × 213 pieces", Section 1 of 2 "213 of 213", then Section 2 of 2 "0 of
     213": "it was 213, and then ask for it again when it was just a junior and a sophomore"). Above, every package
     LINE became its own section, yet every section was given the WHOLE stop's target (stopTargetCount), the page said
     "sections × total", the button would not go until each section had a count, and the finish compared the count
     with total × sections (426), so 213 read as a miscount and a second 213 would have doubled the pieces sent.
     The packages one customer bought go in one stack: every line that is a single stack (Freshman, Sophomore,
     Junior, a custom line, any quantity) is ONE section whose target is their sum (160 + 53 = 213). Only a package
     that is itself several stacks (a Senior: three Junior-sized sections, PACKAGE_META sections > 1) keeps its own
     sections, each with its own target. The section targets always add up to what the stop is. `pkgs` null: the
     shape only (sectionCount), every target 0. */
  function sectionTargets(stop, pkgs) {
    /* loading-clarity-1: a Senior delivery is one stack of its own count (165). */
    if (seniorPiecesOf(stop)) return [pkgs ? seniorPiecesOf(stop) : 0];
    var lines = stopLines(stop);
    var out = [], one = -1, i;
    if (!lines.length) {
      var meta = SOP.PACKAGE_META[stop && stop.pkg];
      for (i = 0; i < (meta && meta.sections ? meta.sections : 1); i++) out.push(0);
      return out;
    }
    lines.forEach(function (l) {
      var qty = Number(l.quantity) || 1;
      var m = SOP.PACKAGE_META[l.package];
      var per = !pkgs ? 0 : (l.package === 'CUSTOM' ? (Number(l.customPieces) || 0) : pkgTargetCount(l.package, pkgs));
      if (m && m.sections > 1) {
        for (i = 0; i < m.sections * qty; i++) out.push(per);
        return;
      }
      if (one < 0) { one = out.length; out.push(0); }
      out[one] += per * qty;
    });
    return out.length ? out : [0];
  }
  function sectionCount(stop) {
    return sectionTargets(stop, null).length;
  }
  /* "213", or "3 × 160" for a Senior's equal sections; unequal sections say their sum. */
  function sectionTargetsWords(targets) {
    var sum = targets.reduce(function (a, b) { return a + b; }, 0);
    var same = targets.length > 1 && targets.every(function (t) { return t === targets[0]; });
    return same ? targets.length + ' \u00d7 ' + targets[0] : String(sum);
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
    hydrateOrderPhotos();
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
        /* practice-eta-1: the words are copied, exactly as on a route, and nothing opens. */
        var practiceSaid = 'PRACTICE: the text is copied, nothing was sent. On a route this opens your texting app to the customer.';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { toast(practiceSaid); },
            function () { copyText(text); });
        } else { copyText(text); }
        toast(practiceSaid);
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
      /* THE WORDS ARE FILLED IN TOO (driver-parity-1, coordinator 2026-10-20: "sms: with the body, plus copy"). The
         Operator opens Messages the same way (operator.js textInMessages): iOS reads `sms:<number>&body=`, others
         `?body=`. The words are still copied first, so a Messages that drops the body leaves nothing lost. */
      var sep = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent || '') ? '&' : '?';
      var url = 'sms:' + digits + sep + 'body=' + encodeURIComponent(text);
      lastSmsUrl = url;
      /* The stop and the step are already in the URL hash, and iOS returns to
         this page rather than reloading it — so coming back from Messages lands
         exactly where the driver left. `location.href` rather than window.open:
         a popup blocker cannot swallow it. */
      try { window.location.href = url; }
      catch (e) { toast('Could not open your texting app. The text is copied. Send it by hand.'); }
    };

    /* TEXTING WITH (Help): only Messages can be opened at a number with the words ready. For another texting
       app the words are copied and he pastes them there; nothing is opened that would land in the wrong app. */
    if ((settings.textingApp || 'MESSAGES') !== 'MESSAGES' && !practiceState.active) {
      copyText(text);
      toast('Copied. Paste it in your texting app.');
      return { opened: false, copied: true, app: settings.textingApp };
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('The words are filled in, and copied too.');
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
      toast('PRACTICE — nothing sent. On a route this opens your texting app.');
      return;
    }
    if (navigator.share) {
      navigator.share({ text: text }).catch(function () { /* user cancelled or share unavailable */ });
    } else {
      copyText(text);
      toast('Copied. Paste it in your texting app.');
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
    { k: 'payment', q: 'Did you say you\u2019ll do the stacking, and once they\u2019re 100% satisfied, you\u2019ll collect payment, and we prefer cash?', important: true },
    { k: 'works', q: 'Did you ask: Does that work for you? Let me know if you have any questions.' }
  ];
  /* A stop that had the agenda ticked before the five points existed counts all five as said. */
  function agendaPointsLegacy(f) {
    return !!f.checks.agenda && !AGENDA_POINTS.some(function (p) { return ('agenda_' + p.k) in f.checks; });
  }
  function agendaPointOn(f, k) { return agendaPointsLegacy(f) || !!f.checks['agenda_' + k]; }
  /* A TRIP AFTER WHICH ANOTHER TRIP OF THE ORDER COMES (release-c-1): nothing is collected on it, so point 4 and the
     example say payment is on the last trip. The last (paying) trip keeps the ordinary words. */
  var AGENDA_PAY_LATER = 'Did you say payment is collected on the last trip, once everything is stacked and they\u2019re 100% satisfied, and we prefer cash?';
  var AGENDA_EXAMPLE_PAY = 'I\'ll do the stacking, and after you\'re 100% satisfied, we\'ll collect payment.';
  var AGENDA_EXAMPLE_PAY_LATER = 'I\'ll do the stacking, and we\'ll collect payment on the last trip, once everything is here and you\'re 100% satisfied.';
  /* A PART OF AN ORDER SPLIT ACROSS DRIVERS that does not collect (split-order-1): the other driver collects. */
  function agendaPayByOther(s) {
    return 'Did you say ' + splitCollector(s) + ' collects payment, once everything is stacked and they\u2019re 100% satisfied, and we prefer cash?';
  }
  function agendaExamplePayByOther(s) {
    return 'I\'ll do the stacking, and ' + splitCollector(s) + ' will collect payment once everything is here and you\'re 100% satisfied.';
  }
  function agendaPointsFor(s) {
    if (!laterTripFollows(s)) return AGENDA_POINTS;
    var q = isEarlierTrip(s) && isSplitPart(s) ? agendaPayByOther(s) : AGENDA_PAY_LATER;
    return AGENDA_POINTS.map(function (p) { return p.k === 'payment' ? { k: p.k, q: q, important: true } : p; });
  }
  /* The door statement, short (owner walkthrough round 2): the owner's agenda example without its closing courtesy
     line, so the whole statement is in sight, big, above the buttons on a 390 phone. The five points are all there. */
  function agendaDoorStatement(s) {
    return agendaExampleFor(s).replace(/\s*Let me know if you have any questions\.\s*$/, '');
  }

  function agendaExampleFor(s) {
    var ex = SOP.MESSAGES.agendaExample;
    if (laterTripFollows(s) && isEarlierTrip(s) && isSplitPart(s)) return ex.replace(AGENDA_EXAMPLE_PAY, agendaExamplePayByOther(s));
    return laterTripFollows(s) ? ex.replace(AGENDA_EXAMPLE_PAY, AGENDA_EXAMPLE_PAY_LATER) : ex;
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
      /* practice-fix (2026-11-22): a Text button said "no call made" in Practice. */
      return '<button type="button" class="btn ' + (cls || '') + '" data-act="sim-call" data-kind="text" data-phone="' +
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
     and open the native apps. Practice Mode simulates them.

     BY POINT WHEN HSF HAS ONE (address-truth-1, Driver 4.26.3; 2026-10-23 Conrad's map went to the wrong town because the
     customer typed Cumming with a Roswell ZIP and the app trusted the town). A destination is either the address text,
     or { lat, lng, label } for an address the map verified: then every app gets the coordinates, and the address is
     only the label, so a wrong town in the text can no longer move the pin. Same formats as
     functions/_lib/address-truth.mjs navUrls(). */
  function navPt(dest) {
    return dest && typeof dest === 'object' && dest.lat !== null && dest.lng !== null &&
      isFinite(Number(dest.lat)) && isFinite(Number(dest.lng)) ? dest : null;
  }
  function navLabel(dest) { return dest && typeof dest === 'object' ? String(dest.label || '') : String(dest || ''); }
  function navLL(pt) { return Number(pt.lat) + ',' + Number(pt.lng); }
  function mapsUrl(dest) {
    var pt = navPt(dest);
    return 'https://www.google.com/maps/dir/?api=1&destination=' + (pt ? navLL(pt) : encodeURIComponent(navLabel(dest))) +
      '&travelmode=driving&dir_action=navigate';
  }
  function wazeUrl(dest) {
    var pt = navPt(dest);
    return pt ? 'https://waze.com/ul?ll=' + navLL(pt) + '&navigate=yes'
      : 'https://waze.com/ul?q=' + encodeURIComponent(navLabel(dest)) + '&navigate=yes';
  }
  /* APPLE MAPS (owner walkthrough round 2, 2026-10-22: not every driver has Google Maps or Waze). maps.apple.com with
     daddr opens the Apple Maps app on an iPhone, with driving directions; q names the pin. */
  function appleMapsUrl(dest) {
    var pt = navPt(dest);
    return pt ? 'https://maps.apple.com/?daddr=' + navLL(pt) + '&q=' + encodeURIComponent(navLabel(dest) || navLL(pt)) + '&dirflg=d'
      : 'https://maps.apple.com/?daddr=' + encodeURIComponent(navLabel(dest)) + '&dirflg=d';
  }
  /* The stop's destination: its verified point (with the verified address as the label), else the address text. */
  function stopDest(s, addr) {
    var p = s && s.navPoint;
    if (navPt(p)) return { lat: Number(p.lat), lng: Number(p.lng), label: String(p.label || addr || '') };
    return addr;
  }
  /* The address the driver reads, big: the verified one when the map checked it, with one quiet line saying so. */
  function stopAddrHtml(s, addr, style) {
    var p = s && s.navPoint;
    var shown = navPt(p) && String(p.label || '').trim() ? String(p.label).trim() : addr;
    return '<p class="rd-addr"' + (style ? ' style="' + style + '"' : '') + (navPt(p) ? ' data-verified-addr="1"' : '') + '>' + addrHtml(shown) + '</p>' +
      (navPt(p) ? '<p class="rd-sub small" data-nav-verified="1">Checked on the map. Your map app goes to this exact spot.</p>' : '');
  }
  var NAV_APPS = [
    { id: 'APPLE', label: 'Apple Maps', url: appleMapsUrl },
    { id: 'GOOGLE', label: 'Google Maps', url: mapsUrl },
    { id: 'WAZE', label: 'Waze', url: wazeUrl }
  ];
  /* His map app: the one he last used, else Apple Maps on an iPhone, else Google Maps. */
  function navAppNow() {
    var v = String(settings.navApp || '');
    if (NAV_APPS.some(function (a) { return a.id === v; })) return v;
    return /iPhone|iPad|iPod/.test(String(navigator.userAgent || '')) ? 'APPLE' : 'GOOGLE';
  }
  function navLink(app, address, cls, label) {
    if (practiceState.active) {
      return '<button type="button" class="btn ' + (cls || '') + '" data-act="sim-open" data-nav-app="' + app.id + '">' + label + '</button>';
    }
    return '<a class="btn ' + (cls || '') + '" href="' + esc(app.url(address)) + '" target="_blank" rel="noopener" data-nav-app="' +
      app.id + '"' + (navPt(address) ? ' data-nav-point="' + esc(navLL(navPt(address))) + '"' : '') + '>' + label + '</a>';
  }
  /* ONE BUTTON FOR HIS MAP APP, AND THE OTHER TWO ONE TAP AWAY. Tapping one remembers it. */
  function navButtonsHtml(address, mainCls) {
    var now = navAppNow();
    var mine = NAV_APPS.filter(function (a) { return a.id === now; })[0];
    var others = NAV_APPS.filter(function (a) { return a.id !== now; });
    return '<div class="rd-nav" data-nav="' + now + '">' + navLink(mine, address, mainCls || 'btn--ghost rd-quiet', 'Open ' + esc(mine.label)) +
      '<p class="rd-sub small rd-nav-other">Other map app: ' + others.map(function (a) {
        return navLink(a, address, 'rd-linkbtn', esc(a.label));
      }).join(' · ') + '</p></div>';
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

  /* SHARING YOUR LOCATION WITH HSF WHILE YOU DELIVER (live-track-1, owner 2026-11-13). One small line at the top of
     every screen while sharing is on for a real route, so a driver always knows: never in Practice, never when off.
     On an iPhone in the browser, where sharing stops the moment he switches to Maps, it also says how to keep it on:
     the HSF Driver app from the App Store (live since 2026-11-10, unlisted link). */
  var DRIVER_APP_STORE_URL = 'https://apps.apple.com/us/app/high-school-firewood-driver/id6820266248';
  /* EFFORTLESS AND HARD TO MISS (live-track-1, owner 2026-11-14: Bowman tapped GO and was never asked; three drivers drove
     without GO). Three things above every screen, never in Practice, only on a paired phone:
       1. LOCATION OFF: a red banner that stays until it is fixed, with OPEN SETTINGS (the iPhone app) or the steps (web).
       2. NEVER ASKED / NOT ALWAYS: one full screen that says why and asks, with ALLOW LOCATION (the phone's own prompt),
          at pairing, on opening the app and the night before; "Not now" hides it until the app is opened again.
       3. iPHONE IN THE BROWSER on route day before GO: one full screen, "Get the HSF Driver app" (App Store link); "Use
          the browser today" hides it for that day. */
  var locAskLater = false;
  var GETAPP_LATER_KEY = 'hsfGetAppLater_v1';
  function locIphoneWeb(st) {
    return !!st && st.provider === 'WEB_FOREGROUND' && /iPhone|iPad|iPod/.test(String((navigator && navigator.userAgent) || ''));
  }
  function locationGuardHtml(st) {
    if (!st || !rdPaired()) return '';
    var need = st.need;
    var native = st.provider === 'NATIVE_BACKGROUND';
    if (need === 'DENIED') {
      return '<div class="loc-off" role="alert" data-loc-off="1"><strong>Location is OFF for HSF.</strong> HSF can\u2019t see ' +
        'your truck, and your customers can\u2019t get arrival times.' +
        (native
          ? ' <a class="btn btn--sm loc-off-btn" href="app-settings:" data-loc-settings="1">OPEN SETTINGS</a>' +
            '<span class="loc-off-steps">Settings &gt; HSF Driver &gt; Location &gt; <strong>Always</strong>, and Precise Location on.</span>'
          : '<span class="loc-off-steps">iPhone: Settings &gt; Privacy &amp; Security &gt; Location Services &gt; Safari Websites ' +
            '&gt; <strong>While Using the App</strong>. Then open HSF again.</span>') +
      '</div>';
    }
    var today = bizToday();
    var shape = routeShape();
    var routeToday = shape && (shape.routeDate || shape.route_date) === today;
    if (locIphoneWeb(st) && routeToday && !st.sharing) {
      var later = null;
      try { later = localStorage.getItem(GETAPP_LATER_KEY); } catch (e) { later = null; }
      if (later !== today) {
        return '<div class="loc-sheet" role="dialog" aria-modal="true" data-loc-getapp-sheet="1">' +
          '<div class="loc-sheet-card"><h2>Get the HSF Driver app</h2>' +
          '<p>In the browser, HSF loses your truck the moment you switch to Maps. The HSF Driver app keeps your route ' +
          'and arrival times working all day.</p>' +
          '<a class="btn btn--primary btn--big" href="' + esc(DRIVER_APP_STORE_URL) + '" target="_blank" rel="noopener" ' +
          'data-loc-getapp="1">GET THE APP</a>' +
          '<p class="small muted">Free. Open it, pick your name, and you\u2019re set.</p>' +
          btn('Use the browser today', 'getapp-later', 'btn--ghost btn--sm') +
        '</div></div>';
      }
    }
    if ((need === 'ASK' || need === 'UPGRADE') && !locAskLater) {
      var upgrade = need === 'UPGRADE';
      return '<div class="loc-sheet" role="dialog" aria-modal="true" data-loc-ask-sheet="' + (upgrade ? 'ALWAYS' : 'ASK') + '">' +
        '<div class="loc-sheet-card"><h2>' + (upgrade ? 'Set location to Always' : 'Turn on location for HSF') + '</h2>' +
        '<p>HSF shares your truck\u2019s location only while you deliver, from GO to FINISH DAY. It keeps customer ' +
        'arrival times right and lets Mr. Ashcroft help if you\u2019re running late.</p>' +
        (upgrade
          ? (native
              ? '<p><strong>Settings &gt; HSF Driver &gt; Location &gt; Always</strong>, and Precise Location on.</p>' +
                '<a class="btn btn--primary btn--big" href="app-settings:" data-loc-settings="1">OPEN SETTINGS</a>'
              : '')
          : (native ? '<p>When your iPhone asks, tap <strong>Allow While Using App</strong>. Later it asks again: tap ' +
                      '<strong>Change to Always Allow</strong>.</p>'
                    : '<p>When your phone asks, tap <strong>Allow</strong>.</p>') +
            btn('ALLOW LOCATION', 'loc-ask', 'btn--primary btn--big')) +
        btn('Not now', 'loc-later', 'btn--ghost btn--sm') +
      '</div></div>';
    }
    return '';
  }
  function locationLiveLineHtml(opts) {
    if (practiceState.active) return '';
    var st = null;
    try { st = window.HSF && HSF.shared && HSF.shared.locationState ? HSF.shared.locationState() : null; }
    catch (e) { st = null; }
    var guard = locationGuardHtml(st);
    /* A PAGE WITH NO ROOM FOR IT (weekend-1 gate 11/14): the arrival-time page before a time is in must show the map
       button and the one-tap minutes without scrolling (driver-flow-next-1); the green line pushed the minutes under the
       footer at 390 x 844. That page leaves out only the reassurance line. LOCATION OFF and the ask always show. */
    if (!st || !st.sharing || (opts && opts.noLiveLine)) return guard;
    var iphoneWeb = locIphoneWeb(st);
    return guard + '<p class="loc-live small" data-loc-live="' + esc(st.provider || '') + '">' +
      '<span class="loc-live-dot" aria-hidden="true"></span>Sharing your location with HSF while you deliver' +
      (iphoneWeb ? ' · <a href="' + esc(DRIVER_APP_STORE_URL) + '" target="_blank" rel="noopener" data-loc-getapp="1">' +
        'Get the HSF Driver app so it keeps working in Maps</a>' : '') +
      '</p>';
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
  /* THE THREE THAT DECIDE WHETHER HE CAN DRIVE (owner 2026-10-24: "Make sure bringing a blower/broom is on the same
     level as bringing a strap and wheelbarrow. Those are all three very important."). driver-redesign-1 had taken the
     leaf blower or broom tick off Prepare for tomorrow; it is back as the third `must` item (sop-data.js YOU_BRING),
     so every check that reads the must items (setup, Practice, Prepare for tomorrow, the receipt's
     GEAR_NOT_CONFIRMED) now needs all three. */
  function gearItemDefs() {
    var y = (window.HSF && HSF.YOU_BRING) || null;
    return ((y && y.items) || []).filter(function (it) { return !!it.must; });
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

  /* NO WHEELBARROW, STRAP OR BLOWER/BROOM MEANS YOU CAN'T DRIVE (owner 2026-10-17, after Bowman reached the barn
     with no wheelbarrow; the blower or broom joined them 2026-10-24). The `must` items come first, big and red,
     under the owner's plain words. Still three real checkboxes and nothing else: a tick is a statement, not a
     commit. */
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
    var items = gearItemDefs();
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
    '</div>' + hsfGivesHtml(false);
  }
  /* HSF GIVES YOU (owner Bray 2026-11-22: "remember we provide HSF shirt, and moisture meter, and envelope for payment").
     The other half of YOU BRING, under it and outside its block (that block is only his own three tick boxes): what HSF
     hands him at the barn, each with what it is for, in words, never as boxes (he ticks them at the barn, where he gets
     them). `rd` draws it for the redesigned pages (Prepare for tomorrow). */
  function hsfGivesHtml(rd) {
    var g = (window.HSF && HSF.HSF_GIVES) || null;
    if (!g || !g.items || !g.items.length) return '';
    var rows = g.items.map(function (it) {
      return '<li data-gives-item="' + esc(it.id) + '"><b>' + esc(it.text) + '</b>: ' + esc(it.how) + '</li>';
    }).join('');
    var list = '<ul style="margin:6px 0 0;padding-left:20px">' + rows + '</ul>';
    return rd
      ? '<div class="rd-box" data-gear="hsfgives" style="margin-top:12px"><span class="rd-note-label">' + esc(g.title) + '</span>' +
          '<span class="rd-sub small" style="display:block;margin-top:4px">' + esc(g.text) + '</span>' + list + '</div>'
      : '<div class="note note--info" role="note" data-gear="hsfgives" style="margin-bottom:12px"><strong>' + esc(g.title) + '</strong>' +
          '<p class="mb0" style="margin-top:4px">' + esc(g.text) + '</p>' + list + '</div>';
  }

  /* THE TRUCK HSF ALREADY HAS IS AN ANSWER (livefix-3-store-3): empty draft fields take the server's. */
  function rdAdoptServerTruck() {
    if (truckUsable(settings.truck)) return;
    var srv = null;
    try { srv = window.HSF && HSF.shared && HSF.shared.serverTruck ? HSF.shared.serverTruck() : null; } catch (e) { srv = null; }
    if (!srv || !truckUsable(srv)) return;
    if (!settings.truck) settings.truck = {};
    ['year', 'make', 'model'].forEach(function (k) {
      if (!String(settings.truck[k] || '').trim()) settings.truck[k] = String(srv[k]);
    });
    saveSettings();
  }
  function rdPaired() {
    try { var st = window.HSF && HSF.shared && HSF.shared.status ? HSF.shared.status() : null; return !!(st && st.paired); }
    catch (e) { return false; }
  }
  function rdAutoConfigure() {
    rdAdoptServerTruck();
    /* The truck is read from HSF once, in the background, and adopted when it lands. */
    try {
      if (!truckUsable(settings.truck) && window.HSF && HSF.shared && HSF.shared.loadTruck) {
        Promise.resolve(HSF.shared.loadTruck()).then(rdAdoptServerTruck, function () {});
      }
    } catch (e) { /* the truck is on Help (My truck) either way */ }
    settings.configured = true;
    saveSettings();
    checkPkgRev();
    if (!shift.driverName) { shift.driverName = canonicalDriverName(); saveShift(); }
    if (route.name === 'setup') location.replace(welcomeDue() ? '#/welcome' : '#/home');
  }

  /* START HERE, ONCE PER DRIVER (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: a new driver landed on an
     empty Home with a dead "Get today's route", the Home Screen steps five taps deep on Help, and Practice below the
     fold). Right after he taps his name: put HSF on the Home Screen (iPhone alerts only reach the Home Screen app),
     then one big PRACTICE button. Shown once for each driver on this phone; never a gate (no training gate). */
  function welcomeDue() {
    var id = gearDriverId();
    return !!id && settings.welcomeSeenFor !== id && !practiceState.active && !previewMode();
  }
  function onHomeScreen() {
    try {
      if (inNativeApp()) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
      return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    } catch (e) { return false; }
  }
  Screens.welcome = function () {
    var who = firstNameOf(pairedName() || canonicalDriverName() || '') || '';
    var home = onHomeScreen();
    return {
      title: 'Start here',
      showBack: false,
      rd: true,
      html: rdPage('', [
        '<p class="rd-kicker">Start here</p>',
        '<h1 class="rd-h1" data-welcome="1">Welcome' + (who ? ', ' + esc(who) : '') + '.</h1>',
        home ? '' :
          '<div class="rd-box" data-install-steps="1"><span class="rd-note-label">1. Put HSF on your Home Screen</span>' +
            '<ol class="rd-steps" style="padding-left:22px;margin:8px 0 0;font-size:inherit">' +
              '<li>In Safari, tap <b>Share</b> (the square with the arrow, at the bottom).</li>' +
              '<li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>' +
              '<li>From now on, open <b>HSF</b> from your Home Screen. Alerts only work from there.</li>' +
            '</ol></div>',
        '<p class="rd-strong" style="margin-top:16px">' + (home ? '' : '2. ') + 'Practice a stop</p>',
        '<p class="rd-sub">A pretend customer, start to finish. Nothing is sent to anyone. Do it as many times as you like.</p>'
      ]),
      actionbar: rdStepBar(rdTextBtn('Later', 'welcome-done'), rdMain('PRACTICE', 'welcome-practice'))
    };
  };

  Screens.setup = function () {
    /* D1, WHO ARE YOU? The names are drawn by the shared layer (it holds the list) and they are the action:
       there is no main button. Not on the list: call the owner. */
    var pst = null;
    try { pst = window.HSF && HSF.shared && HSF.shared.status ? HSF.shared.status() : null; } catch (e) { pst = null; }
    /* Who are you? on a phone nobody is paired on: a new phone, or one whose driver just switched. A phone with no
       shared layer at all (it failed to load) is set up through the same screen once it does. */
    if (!(pst && pst.paired) && !(pst && pst.revoked)) {
      var roster = pst && pst.roster;
      var pairing = !!(pst && (pst.pairing || (pst.request && !pst.requestError)));
      var names;
      if (pairing) names = '';
      else if (!roster) names = '<p class="rd-sub">' + (pst && /^No signal/.test(pst.requestError || '')
        ? 'The names load by themselves when this phone has signal.' : 'Loading the names\u2026') + '</p>';
      else if (!roster.length) names = '<p class="rd-sub">No drivers are set up yet. Call the owner.</p>';
      else names = '<div class="rd-names" role="list" id="driverNames">' + roster.map(function (d) {
        return '<button type="button" class="rd-name" role="listitem" data-act="shared-pick-name" data-driver="' +
          esc(d.driver_id) + '"><span class="rd-name-txt">' + esc(d.display_name) + '</span></button>';
      }).join('') + '</div>';
      return {
        title: 'Who are you?',
        showBack: !!settings.configured,
        rd: true,
        html: pairing ? '' : '<div class="rd" data-pair="names">' +
          '<h1 class="rd-h1" style="font-size:34px">Who are you?</h1>' +
          '<p class="rd-sub" style="margin-bottom:12px">Tap your name.</p>' + names + '</div>' +
          /* The privacy policy, support and Delete my data are reachable before the phone is set up (App Review
             opens the app unpaired), below the names, out of the way of the one thing this screen is for. */
          '<div style="margin-top:28px">' + privacyCardHtml() + '</div>',
        actionbar: settings.operatorPhone
          ? phoneAction('Not on the list? Call the owner', settings.operatorPhone, 'btn--quiet rd-text')
          : ''
      };
    }

    var s = settings;
    var t = truckProfile();
    var missingHtml = '';
    if (offlineState.checked && !offlineState.ready) {
      missingHtml = '<ul class="list small" style="margin-top:8px">' + offlineState.missing.map(function (m) {
        return '<li>Missing: ' + esc(m.label) + '</li>';
      }).join('') + '</ul>';
    }

    return {
      title: 'This phone',
      showBack: true,
      html:
        '<h1 class="rd-h1" style="margin:8px 0 16px">This phone</h1>' +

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
          btn('Prepare for tomorrow', 'goto-checkapp', 'btn--ghost') +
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

        btn('Done', 'goto-home', 'btn--primary')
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
          '<div class="note small"><strong>Senior is a fixed price:</strong> a little more than three Juniors in three deliveries, never 3 × the Junior price — currently ' +
            Pricing.seniorTotalCount(s.packages) + ' pieces / $' + esc(money(fromCents(seniorPriceCentsNow()))) + '.</div>' +
          '<div class="note note--info small">Stops already in progress keep the standard they started with; the driver is offered the update explicitly.</div>' +
        '</div>' +

        '<div class="card">' +
          '<h3 class="h3">Contact & payment destinations</h3>' +
          field('Operator phone number', textInput('settings.operatorPhone', s.operatorPhone, { type: 'tel', inputmode: 'tel' })) +
          '<div class="field" data-zelle-setting="1"><span class="field-label">HSF Zelle recipient</span>' +
            '<p class="rd-strong">' + esc(zelleRecipient()) + '</p>' +
            '<p class="small muted">Email only, never our phone number. Shows as HIGH SCHOOL FIREWOOD LLC.</p></div>' +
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
                             fix: 'Stay on signal. If it does not settle, tell Mr. Ashcroft before you drive.' },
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
                             fix: 'Check which truck you are taking and tell Mr. Ashcroft.' },
    NO_ROUTE_ON_SERVER:    { rank: 5, what: 'You have no route for this day.',
                             fix: 'Nothing to do. If you think you are working, ask Mr. Ashcroft.' },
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
    fix: 'Tell Mr. Ashcroft or Bray before you drive, and say what the app showed.' };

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
  /* =====================================================================
     DRIVER REDESIGN 1: ONE THING AT A TIME (Driver 4.23.0 / v83, owner-approved design 2026-10-18)
     =====================================================================

     WHAT THE OWNER SAW. Bray opened release-c on a phone on 10/18 and called it "immediately overwhelming":
     a "required message not sent" note, three things at the top, a big ROUTE UPDATED banner and a row of tabs he
     did not know, all before he could see where he was. His rule: one thing at a time, and when many things are
     needed, page by page. Claude Design drew that as fifteen driver frames (HSF Simplified Flows, D1 to D15),
     which he approved; this block is those frames.

     THE SHAPE OF EVERY SCREEN. A header with HSF (or Back) and Help. One title. What the step needs and nothing
     else. ONE red main button at the bottom in thumb reach; a second choice is a quiet button or a text button.
     A grey main button says what is missing ("Tick both to finish"). Status is shown only when something is
     wrong, as one problem banner (D14) that takes the main button while it matters.

     WHAT THIS IS NOT. A logic change. The offline queue, the delivered / payment / complete milestones, the
     money rules, the location sharing, the gear check before the route, trip 1 of 2 collecting nothing and the
     review on the last trip are the same code underneath; these functions draw them and call the same actions.
     Where a frame removed something a server rule stands behind, the rule is kept and the thing moved: the
     departure checklist and the ETA text are on Help, the COMPLETE message is still written to the Outbox (now
     a record, never a nag), and a departure with unticked checklist items is recorded as exactly that. */

  /* A GREY BUTTON SAYS WHY, IN ONE LINE UNDER IT (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: "I'm
     parked" was grey with the tick it waited for below the fold, and nothing said so). */
  function rdMain(label, act, data, disabled, why) {
    return btn(label, act, 'btn--primary rd-main', data, disabled) +
      (disabled && why ? '<p class="rd-why" data-why="1">' + esc(why) + '</p>' : '');
  }
  function rdQuiet(label, act, data) { return btn(label, act, 'btn--ghost rd-quiet', data); }
  function rdTextBtn(label, act, data) { return btn(label, act, 'btn--quiet rd-text', data); }
  function rdPage(cls, parts) {
    return '<div class="rd' + (cls ? ' ' + cls : '') + '">' + parts.filter(Boolean).join('') + '</div>';
  }
  function rdTick(key, text, on, act, data, opts) {
    opts = opts || {};
    var attrs = '';
    if (data) Object.keys(data).forEach(function (k) { attrs += ' data-' + k + '="' + esc(data[k]) + '"'; });
    return '<button type="button" class="rd-tick' + (opts.standout ? ' rd-tick--standout' : '') + '" aria-pressed="' +
      (on ? 'true' : 'false') + '" data-act="' + esc(act) + '" data-key="' + esc(key) + '"' + attrs + '>' +
      '<span class="rd-tick-box" aria-hidden="true">&#10003;</span>' +
      '<span class="rd-tick-txt">' + (opts.flag ? '<span class="rd-tick-flag">' + esc(opts.flag) + '</span>' : '') +
        esc(text) + '</span></button>';
  }
  function rdChoice(label, act, on, data) {
    var attrs = '';
    if (data) Object.keys(data).forEach(function (k) { attrs += ' data-' + k + '="' + esc(data[k]) + '"'; });
    return '<button type="button" class="rd-choice" aria-pressed="' + (on ? 'true' : 'false') + '" data-act="' +
      esc(act) + '"' + attrs + '><span class="rd-choice-dot" aria-hidden="true"></span>' + esc(label) + '</button>';
  }
  /* The problem banner (D14): a title, one line, one main button. */
  function rdBanner(key, title, text, actionHtml, extraHtml) {
    return '<section class="rd-banner" data-problem="' + esc(key) + '" role="alert">' +
      '<p class="rd-banner-title">' + esc(title) + '</p>' +
      (text ? '<p class="rd-banner-text">' + esc(text) + '</p>' : '') +
      (actionHtml || '') + (extraHtml || '') + '</section>';
  }
  function rdFirst(s) { return firstNameOf((s && s.name) || '') || (s && s.name) || 'the customer'; }
  /* The town of an address: "81 Invented Release Ln, Cumming, GA 30040" -> "Cumming". */
  function townOf(addr) {
    var parts = String(addr || '').split(',').map(function (p) { return p.trim(); }).filter(Boolean);
    if (parts.length < 2) return '';
    var t = parts[1];
    if (/^(GA|Georgia)\b/i.test(t) || /^\d{5}/.test(t)) return '';
    return t.replace(/\s+(GA|Georgia)(\s+\d{5}(-\d{4})?)?$/i, '');
  }
  /* The street on one line and the rest under it, as the design draws an address. */
  function addrHtml(addr) {
    var a = String(addr || '').trim();
    var i = a.indexOf(',');
    return i === -1 ? esc(a) : esc(a.slice(0, i)) + '<br>' + esc(a.slice(i + 1).trim());
  }

  /* ---------- The delivery, page by page (D5 to D13) ----------

     The step tabs (Arrive / Customer / Deliver / Pay / Review / Done) were one of the "unfamiliar tabs". The pages
     are now the design's: drive there and park, say the agenda, the moisture test, placement, stack and count,
     payment (or "no payment this trip"), and the review on the last trip. "Step 2 of 6" replaces the tabs. The
     header's Back steps to the page before (never browser history), and nothing is erased by walking back. */
  /* driver-parity-1 (owner 2026-10-20: "concepts and progressions from the old app must still be there"): the photo
     match, the cleanup and completion photo, showing the customer the result, and the thank-you text with the
     COMPLETE update are pages again, in the same style. */
  var RD_PAGE_STEPS = {
    navigate: 1, wood: 1, door: 1, agenda: 1, absent: 1, moisture: 1, placement: 1, count: 1, photomatch: 1, photo: 1, final: 1,
    video: 1, extrawork: 1, payment: 1, nopay: 1, review: 1, referral: 1, complete: 1
  };
  function rdPages(s) {
    return stepSequence(s).filter(function (x) { return RD_PAGE_STEPS[x]; });
  }
  /* THE TOTAL NEVER CHANGES UNDER HIM (driver-walkthrough-fixes-1: "Step 11 of 12" became "Step 12 of 13" when the
     referral page was added). The referral is part of the review step now, and the total a stop first showed is kept
     for its path (at the door, or nobody home): a page that comes or goes later (a custom order upgraded to a package
     gains the photo match) never shrinks it, and only a longer path than the one shown can grow it. */
  function stepTotalFor(s) {
    var pages = rdPages(s);
    var path = s.flow.present === false ? 'absent' : 'door';
    var kept = s.flow.stepTotal;
    var n = pages.length;
    if (kept && kept.path === path && kept.n > n) n = kept.n;
    if (!kept || kept.path !== path || kept.n !== n) s.flow.stepTotal = { path: path, n: n };
    return n;
  }
  function stepLabelHtml(s) {
    var pages = rdPages(s);
    var i = pages.indexOf(s.flow.step);
    if (i === -1) return '';
    var total = stepTotalFor(s);
    var trip = tripWords(s);
    return '<p class="rd-step" data-step-label="' + (i + 1) + '/' + total + '">Step ' + (i + 1) + ' of ' +
      total + (trip && (s.flow.step === 'payment' || s.flow.step === 'nopay') ? ' · ' + esc(trip) : '') + '</p>';
  }

  /* A STOP SAVED BY AN OLDER BUILD lands on the page that now holds its step. Nothing recorded moves. */
  var RD_OLD_STEPS = { parked: 1, card: 1, presentQ: 1, cleanup: 1, pullaway: 1, referral: 1 };
  function rdNormalizeStep(s) {
    var f = s.flow;
    if (!f || s.status !== 'PENDING') return;
    var st = f.step;
    var seq = stepSequence(s);
    if (!RD_OLD_STEPS[st] && seq.indexOf(st) !== -1) return;
    if (st === 'parked' || st === 'card' || st === 'presentQ') {
      f.step = !f.parked ? 'navigate' : (f.present === false ? 'absent' : (f.present === true ? 'agenda' : 'door'));
    } else if (st === 'pullaway') {
      f.step = 'complete';
    } else if (st === 'referral') {
      /* The referral page is part of the review step now (driver-walkthrough-fixes-1). */
      f.step = f.referralAnswer ? 'complete' : 'review';
    } else if (st === 'cleanup') {
      /* The cleanup is said on the photo page now (driver-parity-1). */
      f.step = 'photo';
    } else if (st === 'extrawork') {
      /* extra-work-hourly-1: Lyle removed the extra work while he was on its page: on to payment. */
      f.step = paymentDue(s) ? 'payment' : 'nopay';
    } else {
      /* A step this stop no longer has (a photo match on a Freshman, say): the page after the count, or the count. */
      var ci = seq.indexOf('count');
      var countOk = !!(f.checks.delivered && f.checks.neat) && countSatisfied(s) && (s.pkg !== 'CUSTOM' || f.customFinal);
      f.step = (!countOk || ci === -1) ? 'count' : seq[ci + 1];
    }
    if (seq.indexOf(f.far) === -1) f.far = f.step;
  }

  /* The bottom bar of a delivery page: an optional text button above the one main button. */
  function rdStepBar(textHtml, mainHtml) { return (textHtml || '') + mainHtml; }

  /* The last page is the thank-you and FINISH THE STOP again (driver-parity-1), so every other page just moves on. */
  function rdNextAct() { return 'step-next'; }
  /* On to the next page, inside a withStop mutation. */
  function rdAdvance(s) {
    var seq = stepSequence(s);
    var i = seq.indexOf(s.flow.step);
    if (i !== -1 && i < seq.length - 1) s.flow.step = seq[i + 1];
  }

  /* D5. DRIVE THERE, THEN "I'M PARKED". The stop timer starts on the tap, as it always did. */
  /* WHAT THE CUSTOMER OWES, IN ONE PLACE (driver-fixes-2, Bollingham 10/20). Every amount the driver sees (Drive there,
     payment, the order shown to the customer, the last page) is stopDueCents: the approved total, an accepted
     delivery fee included. When there is a fee it is said, so "$315" is never a surprise next to a $295 Junior. */
  function rdFeeSplit(s) {
    var due = stopDueCents(s), fee = stopSurchargeCents(s), extra = stopExtraCents(s);
    var base = due - extra;
    return fee > 0 && base > fee ? { due: due, wood: base - fee, fee: fee, extra: extra } : { due: due, wood: base, fee: 0, extra: extra };
  }
  /* "$295.00 Junior + $20.00 long-distance fee", only when the total carries an accepted fee; "+ $39.00 extra work (1 h
     13 min)" when it carries timed extra work (extra-work-hourly-1). */
  function rdBreakdownWords(s) {
    var p = rdFeeSplit(s);
    if (!p.fee && !p.extra) return '';
    return '$' + money(fromCents(p.wood)) + ' ' + (itemsLabel(s) || pkgLabel(s)) +
      (p.fee ? ' + $' + money(fromCents(p.fee)) + ' long-distance fee' : '') +
      (p.extra ? ' + $' + money(fromCents(p.extra)) + ' extra work (' + Pricing.minutesWords(stopExtraMinutes(s)) + ')' : '');
  }
  function rdBreakdownHtml(s) {
    var w = rdBreakdownWords(s);
    return w ? '<p class="rd-sub" data-pay-breakdown="1">' + esc(w) + '</p>' : '';
  }
  function rdOwesWords(s) {
    if (!paymentDue(s)) return '';
    var xw = stopExtraWork(s);
    var xwUntimed = xw && stopExtraMinutes(s) === null ? ' + ' + rateWords(xw.rateCents) + ' for the extra work' : '';
    if (s.pkg === 'CUSTOM' && !customCountFinal(s)) {
      var f0 = stopSurchargeCents(s);
      /* price-photo-1: an agreed price is what they owe, not "the price from the count". */
      var ag = s.sharedStopId && s.agreedPrice && !s.complimentary ? s.agreedPrice : null;
      return (ag ? '$' + money(fromCents(ag.cents)) + ', the agreed price' + (ag.pieces ? ' for ' + ag.pieces + ' pieces' : '')
        : 'the price from the count') + (f0 > 0 ? ' plus the $' + money(fromCents(f0)) + ' delivery fee' : '') + xwUntimed;
    }
    var p = rdFeeSplit(s);
    if (!p.due) return '';
    return '$' + money(fromCents(p.due)) + (p.fee ? ' ($' + money(fromCents(p.wood)) + ' wood + $' + money(fromCents(p.fee)) + ' delivery fee' +
      (p.extra ? ' + $' + money(fromCents(p.extra)) + ' extra work' : '') + ')'
      : (p.extra ? ' ($' + money(fromCents(p.wood)) + ' + $' + money(fromCents(p.extra)) + ' extra work)' : '')) + xwUntimed;
  }
  /* NOTES AND PLACEMENT AS THEY ARE NOW (order-photos-1, Driver 4.29.0; Carbridge 10/31, Kenmore 11/1). The stop's own
     notes / placement are what was approved and are never rewritten. When Lyle changed the order after the route was
     sent, the server sends the order's words beside them (liveUpdate) and every screen shows THOSE, labelled as an
     update from HSF. An update that cleared the note says so. */
  function stopNotesNow(s) {
    var u = s && s.liveUpdate;
    if (u && u.notesChanged) return { text: String(u.notes || '').trim(), updated: true };
    return { text: String((s && s.notes) || '').trim(), updated: false };
  }
  function stopPlacementNow(s) {
    var u = s && s.liveUpdate;
    if (u && u.placementChanged) return { text: String(u.placement || '').trim(), updated: true };
    return { text: String((s && s.placement) || '').trim(), updated: false };
  }
  /* The order's note box: "Note on the order", or "Updated note from HSF" when it changed after the route was sent. */
  function rdNotesBoxHtml(s) {
    var n = stopNotesNow(s);
    if (!n.text && !n.updated) return '';
    return '<div class="rd-box' + (n.updated ? ' rd-box--updated' : '') + '" data-order-notes="1"' + (n.updated ? ' data-notes-updated="1"' : '') + '>' +
      '<span class="rd-note-label">' + (n.updated ? 'Updated note from HSF' : 'Note on the order') + '</span>' +
      '<span class="rd-note-text">' + esc(n.text || 'HSF removed the note that was on this order.') + '</span></div>';
  }
  /* The older card layouts (the night-before order, the customer card, nobody home) show the same two facts. */
  function notesNotesHtml(s) {
    var pl = stopPlacementNow(s), n = stopNotesNow(s);
    var tag = function (u) { return u ? ' <span class="rd-updated" data-live-update="1">Updated by HSF</span>' : ''; };
    return (pl.text || pl.updated ? '<div class="note note--info" style="margin-top:12px"' + (pl.updated ? ' data-placement-updated="1"' : '') +
        '><strong>Placement / access:</strong>' + tag(pl.updated) + ' ' + esc(pl.text || 'HSF removed the placement note.') + '</div>' : '') +
      (n.text || n.updated ? '<div class="note" style="margin-top:0"' + (n.updated ? ' data-notes-updated="1"' : '') +
        '><strong>Notes:</strong>' + tag(n.updated) + ' ' + esc(n.text || 'HSF removed the note that was on this order.') + '</div>' : '');
  }
  /* THE CUSTOMER'S PHOTOS OF WHERE THE WOOD GOES (order-photos-1). Customers text them (the spot, the rack, the gate);
     Lyle or Bray attach them to the order and they come with the route, also after it was sent. Each one is drawn
     from the bytes saved on this phone (HSF.shared.orderPhotoSrc), so it works with no signal once saved; a tap
     shows it full screen with its caption (the one viewer). One that is not saved yet says so. */
  var BLANK_PHOTO = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  function rdPhotosHtml(s, where) {
    var list = (s && Array.isArray(s.orderPhotos)) ? s.orderPhotos : [];
    if (!list.length) return '';
    var now = (window.HSF && HSF.shared && HSF.shared.orderPhotoNow) ? HSF.shared.orderPhotoNow : function () { return null; };
    return '<div class="rd-photos" data-order-photos="' + list.length + '" data-photos-on="' + esc(where || '') + '">' +
      '<span class="rd-note-label">' + (list.length === 1 ? 'Photo from ' : 'Photos from ') + esc(rdFirst(s)) + '. Tap to see it big.</span>' +
      '<div class="rd-photo-grid">' + list.map(function (p) {
        var src = now(p.id);
        var alt = p.caption ? 'Photo from the customer: ' + p.caption : 'Photo from the customer';
        return '<figure class="rd-photo" data-photo-id="' + esc(p.id) + '">' +
          '<img alt="' + esc(alt) + '" data-order-photo="' + esc(p.id) + '"' + (src ? ' src="' + esc(src) + '"'
            : ' src="' + BLANK_PHOTO + '" data-photo-pending="1"') + '>' +
          (src ? '' : '<span class="rd-photo-wait" data-photo-wait="1">Saving to this phone…</span>') +
          (p.caption ? '<figcaption class="rd-photo-cap">' + esc(p.caption) + '</figcaption>' : '') +
        '</figure>';
      }).join('') + '</div></div>';
  }
  /* After a render: a photo drawn before its bytes were ready gets them now, or says it is not on the phone yet. */
  function hydrateOrderPhotos() {
    try {
      if (!(window.HSF && HSF.shared && HSF.shared.orderPhotoSrc)) return;
      Array.prototype.forEach.call(document.querySelectorAll('img[data-photo-pending]'), function (img) {
        if (img.getAttribute('data-photo-asked')) return;
        img.setAttribute('data-photo-asked', '1');
        var fig = img.closest ? img.closest('.rd-photo') : null;
        Promise.resolve(HSF.shared.orderPhotoSrc(img.getAttribute('data-order-photo'))).then(function (u) {
          var wait = fig && fig.querySelector('[data-photo-wait]');
          if (!u) { if (wait) wait.textContent = 'Not on this phone yet. It saves when there is a signal.'; return; }
          img.src = u;
          img.removeAttribute('data-photo-pending');
          if (wait) wait.remove();
          decorateZoomables();
        }, function () { /* the photo stays as it is */ });
      });
    } catch (e) { /* a photo never blocks a screen */ }
  }

  /* THE ORDER CHECK, PARKED A FEW HOUSES AWAY (owner 2026-10-20): the package and the count, stacked or dumped, the
     extras (a delivery fee, a make-good, a trip of a bigger order), the placement note and what they owe. The order's
     own notes stay in their box below. */
  function rdOrderCheckHtml(s) {
    var pieces = isFillStop(s) ? 'fill the space' : (totalPieces(s) ? 'about ' + totalPieces(s) + ' pieces' : '');
    if (s.pkg === 'FRESHMAN' && totalPieces(s)) pieces = 'exactly ' + totalPieces(s) + ' pieces';
    var rows = [
      ['Deliver', s.seniorDelivery ? seniorWords(s) : (itemsLabel(s) || pkgLabel(s)) + (pieces ? ', ' + pieces : '')],
      ['How', s.service === 'DUMPED' ? 'Dumped' : 'Stacked'],
      stopPlacementNow(s).text ? ['Where', stopPlacementNow(s).text + (stopPlacementNow(s).updated ? ' (updated by HSF)' : '')] : null,
      tripWords(s) ? [isSplitPart(s) ? 'Split order' : 'Trip', tripWords(s)] : null,
      rdOwesWords(s) ? ['They owe', rdOwesWords(s)] : null
    ].filter(Boolean);
    return '<div class="rd-box" data-order-check="1"><span class="rd-note-label">Check the order</span>' +
      rows.map(function (r) {
        return '<span class="rd-check-row"><b>' + esc(r[0]) + ':</b> ' + (r[0] === 'They owe'
          ? '<b data-owes-line="1">' + esc(r[1]) + '</b>' : esc(r[1])) + '</span>';
      }).join('') + '</div>';
  }
  /* THE CUSTOMER, ALWAYS IN REACH (driver-undo-1, owner Bray 2026-11-22 12:25 PM: Ansel at the Sutherlands', nobody
     answering: "Needs their number so he can contact them, and all that information so he can give them a call").
     Every page of an open stop starts with who it is, the number in full and Call / Text, and ends with the whole card:
     the address and his map, the placement, the note (gate codes, where to stack), the time they were promised. All of
     it is the stop as saved on this phone, so it works with no signal; tel: and sms: open the phone's own apps. On a stop the
     office is texting for, the card says so (the number is still there: a driver at the door may need it). */
  function phoneShown(p) {
    var d = String(p || '').replace(/[^0-9]/g, '');
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : String(p || '').trim();
  }
  /* ON THE SHOW CUSTOMER ROW, NOT ABOVE IT (driver-undo-1, owner call 2026-11-22). The first shape added a line over
     that row (about 26 px), which pushed the minute buttons on the arrival-text page and the door's agenda statement
     below the fold (both pages had about a pixel to spare). Now the name and the number in full share the row the
     Show customer chip was already on, so the top of a stop page is no taller than before. Tapping the number calls
     (Practice: the simulated call); Call and Text buttons are in the customer card under the page. A long first name is
     shortened with an ellipsis, never the number. On the payment page (no Show customer chip there, as before) nothing
     is added at the top; the card under the page has the number. */
  function rdContactStripHtml(s, showChip) {
    var show = showChip ? '<button type="button" class="btn rd-chip rd-contact-show" data-show-customer="' + esc(s.id) + '">Show customer</button>' : '';
    if (!s || s.status !== 'PENDING' || !showChip) return show ? '<div class="rd-showbar">' + show + '</div>' : '';
    var shown = phoneShown(s.phone);
    var digits = telDigits(s.phone);
    var num = !digits
      ? '<span class="rd-contact-phone rd-contact-none" data-contact-phone="0">no number on this stop, call the office</span>'
      : practiceState.active
        ? '<button type="button" class="rd-contact-phone rd-contact-tap" data-act="sim-call" data-phone="' + esc(s.phone || '') +
          '" data-contact-phone="1">' + esc(shown) + '</button>'
        : '<a class="rd-contact-phone" data-contact-phone="1" href="tel:' + esc(digits) + '">' + esc(shown) + '</a>';
    return '<div class="rd-showbar rd-contact" data-contact-strip="' + esc(s.id) + '">' +
      '<p class="rd-contact-line"><span class="rd-contact-name">' + esc(rdFirst(s)) + '</span>' +
        '<span class="rd-contact-dot">\u00a0\u00b7\u00a0</span>' + num + '</p>' +
      show +
    '</div>';
  }
  function rdContactCardHtml(s) {
    if (!s || s.status !== 'PENDING') return '';
    var addr = String(s.address || '').trim();
    var pl = stopPlacementNow(s), n = stopNotesNow(s);
    var rows = [
      ['Phone', telDigits(s.phone) ? phoneShown(s.phone) : 'No number on this stop'],
      ['Address', addr || 'No address on this stop'],
      pl.text ? ['Where it goes', pl.text + (pl.updated ? ' (updated by HSF)' : '')] : null,
      n.text ? ['Note', n.text + (n.updated ? ' (updated by HSF)' : '')] : null,
      promiseWords(s) ? ['Promised', promiseWords(s)] : null,
      s.officeContact ? ['Texting', 'The office is texting this customer'] : null
    ].filter(Boolean);
    return '<div class="rd-box rd-contact-card" data-contact-card="' + esc(s.id) + '">' +
      '<span class="rd-note-label">' + esc(s.name || 'Customer') + '</span>' +
      rows.map(function (r) { return '<span class="rd-check-row"><b>' + esc(r[0]) + ':</b> ' + esc(r[1]) + '</span>'; }).join('') +
      '<div class="rd-two" style="margin-top:10px">' +
        (telDigits(s.phone) ? phoneAction('Call ' + esc(rdFirst(s)), s.phone, 'btn--ghost rd-quiet') +
          smsAction('Text ' + esc(rdFirst(s)), s.phone, 'btn--ghost rd-quiet') : '') +
      '</div>' +
      (addr ? navButtonsHtml(stopDest(s, addr), 'btn--ghost rd-quiet') : '') +
    '</div>';
  }

  /* TAKING BACK A ONE-WAY TAP (driver-undo-1, owner 2026-11-22: "people don't have the ability to go back and therefore
     make mistakes"). "I sent it. Start driving", "I'm parked" and "Start unloading" each have a way back until the wood is
     delivered. The tap stays on record; the take-back is one more event (UNDO) naming it, so HSF sees both. */
  function rememberTap(s, type, res) {
    if (!s || !s.flow) return;
    if (!s.flow.tapIds || typeof s.flow.tapIds !== 'object') s.flow.tapIds = {};
    s.flow.tapIds[type] = res && res.event_id ? res.event_id : null;
  }
  /* Past this, nothing on the stop is taken back from the phone: the wood is delivered (or the stop closed). */
  function undoLocked(s) {
    return !s || !s.flow || s.status !== 'PENDING' || !!s.flow.deliveredRecordedAt || !!s.flow.stackedAt;
  }
  function recordUndo(s, type, why) {
    var ids = s.flow.tapIds || {};
    sharedMirror('UNDO', s, { undoes: type, undoes_event_id: ids[type] || null, reason: why || null,
      at: new Date().toISOString() });
    if (s.flow.tapIds) delete s.flow.tapIds[type];
    if (!Array.isArray(s.flow.undone)) s.flow.undone = [];
    s.flow.undone.push({ type: type, at: Date.now() });
  }
  /* The way back on the page he lands on after the tap. */
  function rdUndoEtaHtml(s) {
    var f = s.flow;
    if (!f.etaTextSent || f.parked || s.officeContact || undoLocked(s)) return '';
    /* "I already sent it" with the text never opened here: ask once, plainly, with the way back as the button. */
    if (!f.etaTextOpenedAt && !f.etaSkipped) {
      return rdBanner('eta-check', 'Did ' + rdFirst(s) + ' get your arrival text?',
        'You tapped that it was sent without opening it here. If it did not go, send it now.',
        rdQuiet('Send the arrival text', 'rd-undo-eta', { id: s.id }));
    }
    return '<div data-undo="ETA_SENT">' + rdTextBtn('I didn\u2019t send the text. Go back', 'rd-undo-eta', { id: s.id }) + '</div>';
  }
  function rdUndoParkedHtml(s) {
    var f = s.flow;
    if (!f.parked || f.unloadStartedAt || undoLocked(s)) return '';
    if (f.step !== 'navigate' && f.step !== 'wood' && f.step !== 'door') return '';
    return '<div data-undo="PARKED">' + rdTextBtn('Not parked yet? Undo \u201cI\u2019m parked\u201d', 'rd-undo-parked', { id: s.id }) + '</div>';
  }

  function rdArrivePage(s) {
    var f = s.flow;
    var woodUnknown = !f.enoughWood && !enoughWoodKnown(s);
    var addr = String(s.address || '').trim();
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Drive to ' + esc(s.name || 'the next stop') + '</h1>',
        /* review-status-1: whether they already left us a Google review, by their name, before he walks up. */
        rdReviewLineHtml(s),
        /* WHAT THE BUTTON WAITS FOR IS IN SIGHT (driver-walkthrough-fixes-1: "I'm parked" waited for this tick, which
           was below the fold). Enough wood is settled at the barn (the load confirmed, or the one-load day's "loaded"
           tick); only a stop whose load nobody confirmed asks it, once. */
        woodUnknown || f.enoughWood && !enoughWoodKnown(s)
          ? rdTick('enoughWood', 'I have enough wood for ' + rdFirst(s), !!f.enoughWood, 'flow-check', { id: s.id })
          : '',
        stopAddrHtml(s, addr),
        f.etaTextSent && s.plannedEta ? '<p class="rd-sub" data-eta-sent="1">' + esc(rdFirst(s)) + ' was told about <b>' +
          esc(fmtTime12(s.plannedEta)) + '</b>.</p>' : '',
        /* driver-undo-1: the arrival text marked sent by mistake, and "I'm parked" tapped too soon, each have a way back. */
        rdUndoEtaHtml(s),
        rdUndoParkedHtml(s),
        /* PARK FIRST, IN THE OLD APP'S WORDS (6de094f4 renderStepParked: "Drive until you are about 2–3 houses away." /
           "Pull over and park safely, out of the road."), and there, the old customer-card check (SOP 6, "Before each
           customer": package, amount due, stacking or dumping, placement, special notes) as one short box. */
        /* The "2-3 houses away" line is gone (owner walkthrough round 2): once the map app is open it is not read. */
        '<p class="rd-strong" data-order-first="1">Check the order before you pull up.</p>',
        rdOrderCheckHtml(s),
        /* extra-work-hourly-1: the extra work by the hour, in sight before he walks up. */
        extraWorkNoteHtml(s),
        /* A note on the order (a gate code, a dog) is read before he walks up, so it is here, only when there is one.
           A note Lyle changed after the route was sent is the one shown, labelled as an update (order-photos-1). */
        rdNotesBoxHtml(s),
        /* The customer's photos of where the wood goes (the gate, the rack), next to the note. */
        rdPhotosHtml(s, 'arrive'),
        /* One trip of a bigger order: which trip, and what to bring on it. */
        tripWords(s) ? '<p class="rd-sub" data-trip="' + esc(tripWords(s)) + '">' + esc(tripWords(s)) + ' \u00b7 bring ' +
          esc(pkgLabel(s)) + '</p>' : '',
        /* What kind of job it is, before he starts (5.0H.79): a make-good, and a stop that collects nothing. */
        isMakeGood(s) ? '<div class="rd-box" data-make-good="1">Make-good: HSF owes this customer this delivery. Do the job exactly as normal.</div>' : '',
        !paymentDue(s) ? '<p class="rd-sub" data-pay-later="1">' + (isEarlierTrip(s) && isSplitPart(s)
          ? 'No payment at this stop, collected by ' + esc(splitCollector(s)) + '.'
          : isEarlierTrip(s)
          ? 'No payment this trip. Payment' + (s.visit && s.visit.orderAmountDueCents ? ' ($' + esc(money(fromCents(s.visit.orderAmountDueCents))) + ')' : '') + ' is on the last trip.'
          : 'No payment due at this stop.') + '</p>' : '',
        navButtonsHtml(stopDest(s, addr))
      ]),
      actionbar: rdMain('I’m parked', 'rd-parked', { id: s.id }, woodUnknown,
        'Tick “I have enough wood for ' + rdFirst(s) + '” first.')
    };
  }

  /* D5, FIRST HALF: TEXT THE CUSTOMER YOUR ARRIVAL TIME (driver-parity-1, owner 2026-10-20).
     Every customer text says "your driver will text you an exact arrival time when he leaves", so the ETA text is
     part of Drive there again, exactly as the old NAVIGATE / SEND ETA step had it: open the map, read the arrival
     time, the app adds HSF's 5 minute buffer and writes the text, he sends it, and the button that says it went is
     the one that starts the drive (ETA_SENT, then STARTED_DRIVING, the same records in the same order). A live
     estimate that breaks the promised window says CALL, because a text is not enough when a promise moves. */
  function rdEtaTold(s) { return s.flow.mapsArrival ? addMinutes(s.flow.mapsArrival, 5) : ''; }
  function rdEtaDefault(s, told) {
    return SOP.MESSAGES.preArrival({ partOfDay: partOfDay(told, true), title: s.title, name: s.name,
      driver: shift.driverName || '[DRIVER NAME]', eta: fmtTime12(told) || '[ETA]', pays: paymentDue(s) });
  }
  /* ASK TO COME EARLY (no-idle-1, owner 2026-11-07: "If a driver gets there earlier, they can send a text: 'Hey, is it
     okay if I come a little bit earlier?'"). When the time his map gives gets him to a customer EARLY_ASK_OVER minutes
     or more before the window they were told (the day-before text; else their promised window opens), the page offers
     one tap: the ready text opens in Messages and HSF is told he asked; then "Did they say yes?". A yes is a possibility
     for this stop, never a promise HSF made; a no keeps the time. Never in Practice. */
  var EARLY_ASK_OVER = 10;
  function earlyOpenMin(s) {
    if (s && s.toldStartMin !== null && s.toldStartMin !== undefined && isFinite(Number(s.toldStartMin))) return Number(s.toldStartMin);
    if (s && s.promiseOpenMin !== null && s.promiseOpenMin !== undefined && isFinite(Number(s.promiseOpenMin))) return Number(s.promiseOpenMin);
    return null;
  }
  function earlyClockShort(m) { var t = fmtTime12(minutesToHHMM(m)); return t.replace(/\s?[AP]M$/, ''); }
  function earlyAskOf(s, told) {
    var open = earlyOpenMin(s);
    var arr = told ? hhmmToMinutes(told) : null;
    if (open === null || arr === null || open - arr < EARLY_ASK_OVER) return null;
    var at = Math.ceil(arr / 5) * 5;
    return { open: open, at: at, by: open - arr };
  }
  function earlyAskText(s, at) {
    var greet = SOP.greetName(s.title, s.name);
    return 'Hi' + (greet ? ' ' + greet : '') + ', this is ' + rdDriverFirst() + ' with High School Firewood. ' +
      'Is it okay if I come a little earlier, around ' + earlyClockShort(at) + '?';
  }
  function earlyAnswerOf(s) {
    var f = s && s.flow;
    if (f && f.earlyAnswer) return f.earlyAnswer;
    var srv = s && s.earlyAskServer;
    return srv && srv.answer ? srv.answer : null;
  }
  function rdEarlyAsk(s, told) {
    var e = earlyAskOf(s, told);
    var answer = earlyAnswerOf(s);
    var who = SOP.greetName(s.title, s.name) || rdFirst(s);
    if (answer === 'YES') {
      return '<div class="rd-box" data-early-ask="YES"><span class="rd-check-row"><b>' + esc(who) + ' said yes</b> to you coming early' +
        (s.flow.earlyAsk && s.flow.earlyAsk.at ? ', around ' + esc(fmtTime12(minutesToHHMM(s.flow.earlyAsk.at))) : '') + '.</span></div>';
    }
    if (!e) return '';
    if (answer === 'NO') {
      return '<div class="rd-box" data-early-ask="NO"><span class="rd-check-row">' + esc(who) + ' said no to early. Their time starts ' +
        '<b>' + esc(fmtTime12(minutesToHHMM(e.open))) + '</b>.</span></div>';
    }
    var asked = s.flow.earlyAsk && s.flow.earlyAsk.askedAt;
    var text = earlyAskText(s, e.at);
    return '<div class="rd-box rd-early" data-early-ask="' + (asked ? 'ASKED' : 'OFFER') + '" data-early-at="' + esc(String(e.at)) + '">' +
      '<p class="rd-strong">You\u2019d be about ' + esc(String(e.by)) + ' min early for ' + esc(who) + '</p>' +
      '<p class="rd-sub">Their time starts ' + esc(fmtTime12(minutesToHHMM(e.open))) + '. Ask if you can come around ' +
        esc(earlyClockShort(e.at)) + ' instead of waiting.</p>' +
      '<p class="rd-sub" data-early-text="1">\u201c' + esc(text) + '\u201d</p>' +
      (asked
        ? '<p class="rd-label">Did ' + esc(who) + ' say yes?</p><div class="rd-two" data-early-answer="1">' +
            btn('Yes, come early', 'early-answer', 'btn--ghost', { id: s.id, v: 'YES' }) +
            btn('No, keep the time', 'early-answer', 'btn--ghost', { id: s.id, v: 'NO' }) + '</div>'
        : btn('Ask to come early', 'early-ask', 'btn--ghost rd-quiet', { id: s.id, v: e.at })) +
    '</div>';
  }
  function rdPromiseCall(s, told) {
    var breach = told ? promiseBreach(s, told) : null;
    if (!breach) return '';
    /* live-dispatch-1: never when the office handles this customer, and never a dead end: one tap past it. */
    if (s.officeContact || (s.flow.skipped && s.flow.skipped.CALL)) return '';
    /* no-idle-1: early is an ask, not a call (rdEarlyAsk above); only a LATE promise is a call. */
    if (breach.kind === 'EARLY') return '';
    return rdBanner('promise', 'Call ' + rdFirst(s) + ' instead',
      'You will get there at ' + fmtTime12(told) + '. They were promised ' + promiseWords(s) +
        (breach.kind === 'LATE' ? '. This runs about ' + breach.by + ' minutes past it.'
          : '. This is about ' + breach.by + ' minutes early.') + ' A text is not enough when a promise moves.',
      phoneAction('Call ' + esc(rdFirst(s)), s.phone, 'btn--primary rd-main') +
        btn('Office is handling it / Skip call', 'rd-skip-call', 'btn--quiet btn--sm rd-skip-link', { id: s.id }));
  }
  var RD_ETA_MINUTES = [5, 10, 15, 20, 25, 30, 40, 50];
  function rdEtaMinutesHtml(s) {
    return '<p class="rd-label">2. Tap the minutes your map shows</p>' +
      '<div class="rd-minutes" data-eta-minutes="1">' +
      RD_ETA_MINUTES.map(function (n) {
        return btn(n + ' min', 'rd-eta-min', 'btn--ghost rd-min', { id: s.id, v: n });
      }).join('') + '</div>';
  }
  /* A newer route waiting (an update found when the last stop was finished): said on the next customer's page too,
     because that page is where he sets off from now (driver-flow-next-1). */
  function rdRouteChangedHtml() {
    if (practiceState.active || previewMode()) return '';
    var st = null;
    try { st = window.HSF && HSF.shared && HSF.shared.status ? HSF.shared.status() : null; } catch (e) { st = null; }
    var closedDay = false;
    try { closedDay = !!dayClose().closed; } catch (e) { closedDay = false; }
    if (!st || !st.pendingUpdate || closedDay) return '';
    var rc = routeChangedWords(st);
    return rdBanner(rc.key, rc.title, rc.text, rdMain('See my new route', 'rd-new-route'));
  }
  /* WHAT A WAITING ROUTE UPDATE IS, IN WORDS (move-stop-1, owner 11/22: the drivers kept asking "will the app change?").
     A stop the office added says so, by name (or address when the name is not on the phone yet), and who it came from. */
  function routeChangedWords(st) {
    var adds = (st && st.pendingAdds) || [];
    var away = (st && st.pendingAway) || [];
    var office = adds.filter(function (x) { return x.office; });
    var who = function (x) { return x.name || x.address || 'A customer'; };
    if (office.length) {
      return { key: 'office-added-pending', title: 'NEW STOP added by the office',
        text: (office.length === 1 ? who(office[0]) + (office[0].from ? ' (was on ' + office[0].from + '’s route)' : '') + ' is now yours.'
          : office.length + ' new stops are now yours: ' + office.map(who).join(', ') + '.') +
          (away.length ? ' ' + away.map(function (x) { return x.name; }).join(', ') + ' went to another driver.' : '') +
          ' See where it goes before you drive.' };
    }
    if (away.length) {
      return { key: 'route-changed', title: 'Your route changed.',
        text: away.map(function (x) { return x.name; }).join(', ') + (away.length === 1 ? ' is' : ' are') +
          ' going to another driver. Check your new list before you drive.' };
    }
    return { key: 'route-changed', title: 'Your route changed.', text: 'The owner moved a stop. Check your new list before you drive.' };
  }
  /* ---------- Stops the office added or moved away (move-stop-1) ---------- */
  function officeAddedUnseen(s) {
    if (!s || !s.officeAdded || s.status !== 'PENDING' || practiceState.active) return false;
    var seen = shift.officeSeen || {};
    return !seen[s.sharedStopId || s.id];
  }
  function markOfficeAddedSeen(s) {
    shift.officeSeen = shift.officeSeen || {};
    shift.officeSeen[s.sharedStopId || s.id] = Date.now();
    saveShift();
  }
  function officeNoticesHtml() {
    if (practiceState.active || previewMode()) return '';
    var out = '';
    /* Said for the rest of that day at most (18 hours), until he taps OK. */
    var gone = (Array.isArray(shift.movedAwayNotice) ? shift.movedAwayNotice : []).filter(function (g) {
      return g && g.name && Date.now() - (Number(g.at) || 0) < 18 * 3600000; });
    if (gone.length) {
      out += rdBanner('moved-away', gone.length === 1 ? gone[0].name + ' went to another driver.' : gone.length + ' stops went to another driver.',
        (gone.length === 1 ? '' : gone.map(function (g) { return g.name; }).join(', ') + '. ') +
          'The office moved ' + (gone.length === 1 ? 'it' : 'them') + '. It is off your route: do not deliver there.',
        rdMain('OK', 'moved-away-ok'));
    }
    var added = shift.stops.filter(officeAddedUnseen);
    if (added.length) {
      var a = added[0];
      var label = a.name || a.address || 'A new stop';
      out += '<section class="rd-banner rd-banner--new" data-problem="office-added" data-office-added="' + esc(a.id) + '" role="status">' +
        '<p class="rd-banner-title">NEW STOP added by the office</p>' +
        '<p class="rd-banner-text">' + esc(label) + (a.officeAdded.from ? ' (was on ' + esc(a.officeAdded.from) + '’s route)' : '') +
          (added.length > 1 ? ' and ' + (added.length - 1) + ' more' : '') + '. It is on your route now.</p>' +
        rdMain('Open the new stop', 'goto-stop', { id: a.id }) + '</section>';
    }
    return out;
  }
  function rdEtaPage(s) {
    var f = s.flow;
    var first = rdFirst(s);
    /* THE OFFICE IS IN TOUCH WITH THIS CUSTOMER (live-dispatch-1): no arrival text, no call, just the map and go. */
    if (s.officeContact && !f.startedDriving) {
      return {
        html: rdPage('', [rdJustDoneHtml(s), rdRouteChangedHtml(), stepLabelHtml(s),
          '<h1 class="rd-h1" data-eta-page="office">Drive to ' + esc(first) + '</h1>', rdOfficeHtml(s),
          stopAddrHtml(s, String(s.address || '').trim(), 'margin-top:14px'),
          navButtonsHtml(stopDest(s, String(s.address || '').trim()), 'btn--ghost rd-quiet rd-nav-big'),
          promiseWords(s) ? '<p class="rd-sub" data-promised="1">Promised: <b>' + esc(promiseWords(s)) + '</b></p>' : '']),
        actionbar: rdMain('Start driving', 'rd-office-go', { id: s.id })
      };
    }
    var told = rdEtaTold(s);
    var addr = String(s.address || '').trim();
    var text = '', stale = false;
    if (told) {
      stale = f.prearrivalText !== null && f.prearrivalText !== undefined && f.prearrivalText.indexOf(fmtTime12(told)) === -1;
      text = f.prearrivalText === null || f.prearrivalText === undefined ? rdEtaDefault(s, told) : f.prearrivalText;
    }
    var opened = !!f.etaTextOpenedAt;
    var bar;
    if (!told) bar = rdMain('Text ' + esc(first), 'noop', null, true, 'Tap the minutes your map shows first.');
    else if (stale) bar = rdMain('Text ' + esc(first), 'noop', null, true, 'Fix the time in the text first.');
    else if (!opened) bar = rdStepBar(rdTextBtn('I already sent it. Start driving', 'start-driving', { id: s.id, sent: 1 }),
      rdMain('Text ' + esc(first), 'rd-eta-text', { id: s.id }));
    else bar = rdStepBar(rdTextBtn('Text it again', 'rd-eta-text', { id: s.id }),
      rdMain('I sent it. Start driving', 'start-driving', { id: s.id, sent: 1 }));
    return {
      /* WITH A TIME IN, THE TEXT LEADS THE PAGE (practice-eta-1, owner 2026-10-21: in Practice he never saw it). The
         on-my-way text is right under the heading, in full and editable, with Copy and Reset; the map, the time and
         the old buffer lines are under it, to change the time. Before a time is in, the map and the time box lead. */
      html: rdPage('', [
        rdJustDoneHtml(s),
        rdRouteChangedHtml(),
        stepLabelHtml(s),
        '<h1 class="rd-h1" data-eta-page="1">Text ' + esc(first) + ' your arrival time</h1>',
        told ? '<p class="rd-label">Send ' + esc(first) + ' this on-my-way text</p>' : '',
        stale ? rdBanner('eta-stale', 'The text does not say ' + fmtTime12(told), 'The arrival time changed after you edited it. Fix the time in the text, or reset it.',
          rdQuiet('Reset to the current time', 'prearrival-reset', { id: s.id })) : '',
        told ? textArea('stop.' + s.id + '.flow.prearrivalText', text, { rows: 6 }) : '',
        told ? '<p class="rd-sub" data-reread="1">Check the name and the arrival time.</p>' : '',
        told ? '<div class="rd-two" data-eta-tools="1">' + rdQuiet('Copy the text', 'prearrival-copy', { id: s.id }) +
          (f.prearrivalText !== null && f.prearrivalText !== undefined && !stale
            ? rdQuiet('Reset to standard wording', 'prearrival-reset', { id: s.id }) : '') + '</div>' : '',
        told ? lastNameFlagHtml(s) : '',
        rdPromiseCall(s, told),
        practiceState.active ? '' : rdEarlyAsk(s, told),
        stopAddrHtml(s, addr, 'margin-top:14px'),
        '<p class="rd-label">' + (told ? 'The map' : '1. Open your map to see when you get there') + '</p>',
        /* THE ONE BUTTON BEFORE THE TEXT (driver-flow-next-1): until a time is in, his map app is the thing to tap. */
        navButtonsHtml(stopDest(s, addr), told ? '' : 'btn--ghost rd-quiet rd-nav-big'),
        /* ONE TAP FOR THE TIME (driver-flow-next-1): the minutes his map shows, from now, right under the map button;
           the clock time is the other way in. The same field, the same +5 minute buffer; the time still comes off his
           map. */
        told ? '' : rdEtaMinutesHtml(s),
        '<p class="rd-label">' + (told ? 'Your map says you get there at' : 'Or the time your map says you get there') + '</p>',
        textInput('stop.' + s.id + '.flow.mapsArrival', f.mapsArrival, { type: 'time' }),
        practiceState.active
          ? '<p class="rd-sub" data-practice-time="1">Practice: a sample map time is filled in. On a route you read it off your map app.</p>'
          : (told ? '' : '<p class="rd-sub" data-time-hint="1">Tap the minutes or set the time. The text to ' + esc(first) + ' appears at the top.</p>'),
        promiseWords(s) ? '<p class="rd-sub" data-promised="1">Promised: <b>' + esc(promiseWords(s)) + '</b></p>' : '',
        /* THE OLD "3. Send the customer their ETA" lines (6de094f4): the navigation arrival, HSF's +5 minute buffer,
           and the time the text says. */
        told ? '<div class="rd-box" data-eta-math="1"><span class="rd-check-row">Navigation arrival: <b>' + esc(fmtTime12(f.mapsArrival)) + '</b></span>' +
          '<span class="rd-check-row">HSF customer buffer: <b>+5 min</b> (small delays never make you late)</span>' +
          '<span class="rd-check-row" data-told="' + esc(fmtTime12(told)) + '">' + esc(first) + ' will be told <b>' +
          esc(fmtTime12(told)) + '</b>.</span></div>' : ''
      ]),
      noLiveLine: !told,
      actionbar: bar
    };
  }

  /* AT THE DOOR (owner 2026-10-20): walk up, knock or ring, and say who you are, before the agenda. The SOP's own
     rule ("Greet them, use their name if you know it", HSF_OPERATING_STANDARD) in plain words, with the greeting
     the customer texts use (recorded title and last name, else the first name). The customer answering is the
     old "Is the customer here?"; nobody answering is the not-home path, unchanged. */
  function rdDriverFirst() {
    var n = pairedName() || canonicalDriverName() || '';
    return firstNameOf(n) || n || 'your name';
  }
  function rdDoorWords(s) {
    var greet = SOP.greetName(s.title, s.name);
    return 'Hi' + (greet ? ' ' + greet : '') + ', I’m ' + rdDriverFirst() + ' with High School Firewood. ' +
      'I’m here with your firewood delivery.';
  }
  function rdDoorPage(s) {
    var first = rdFirst(s);
    var early = new Date().getHours() < 8;
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Walk to the door</h1>',
        /* THE ONE AGENDA STATEMENT, BIG, BEFORE HE WALKS UP (owner walkthrough round 2, 2026-10-22: "drivers won't read a
           script while standing at the door"). It is the owner's door agenda (sop-data.js agendaExample, with the
           last-trip payment wording on an earlier trip). The next page asks one question: did you say it? */
        '<p class="rd-sub">Knock, say who you are, then say this to ' + esc(first) + ':</p>',
        '<div class="rd-say rd-say--big" data-say="door" data-agenda-statement="1">“' + esc(agendaDoorStatement(s)) + '”</div>',
        s.expectedHome === 'NO' ? '<p class="rd-sub" data-expected-absent="1">The order says ' + esc(first) +
          ' may not be home. If so, do not knock: tap ' + esc(first) + ' isn’t here.</p>' : '',
        early && s.expectedHome !== 'NO' ? '<p class="rd-sub" data-before-8="1">Before 8 AM, do not knock unless ' + esc(first) +
          ' is expecting you.</p>' : ''
      ]),
      actionbar: rdStepBar(rdTextBtn(esc(first) + ' isn’t here', 'flow-present', { id: s.id, v: 'no' }),
        rdMain(esc(first) + ' answered', 'flow-present', { id: s.id, v: 'yes' }))
    };
  }

  /* D6. THE AGENDA, SAID AT THE DOOR. The five points are the SOP's own example (sop-data.js agendaExample),
     cut where its five points are, so a driver ticks the words he says. Point 4, the payment, stands out; on a
     trip after which another trip follows it says payment is on the last trip. A text button is the way into the
     not-home path, which is unchanged. */
  function agendaSayParts(s) {
    var ex = agendaExampleFor(s);
    var m = ex.match(/^(.*?time,)\s+(.*?wood\.)\s+(.*?wood\.)\s+(.*?)\s+(Does that work.*)$/);
    var points = agendaPointsFor(s);
    if (!m) return points.map(function (p) { return { k: p.k, words: p.q, important: !!p.important }; });
    return points.map(function (p, i) {
      return { k: p.k, words: '“' + m[i + 1] + '”', important: !!p.important };
    });
  }
  /* DID YOU SAY IT? (owner walkthrough round 2): one question, Yes or No, recorded (flow.agendaSaid, and a NOTE event
     AGENDA_SAID). Yes is the agenda said (checks.agenda, what practice scores); No is recorded too and the stop goes on. */
  function rdAgendaPage(s) {
    var f = s.flow;
    var first = rdFirst(s);
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1" data-agenda-question="1">Did you say it?</h1>',
        '<p class="rd-sub">The agenda, to ' + esc(first) + ': the truck and the wood, where it goes, the stacking, and when they pay.</p>',
        /* For a driver who came here without the door page (nobody answered, then they came out): the words, one tap away. */
        '<details class="help" data-agenda-words="1"><summary>What to say</summary><div class="help-body">“' + esc(agendaExampleFor(s)) + '”</div></details>',
        s.expectedHome === 'NO' && f.present !== true
          ? '<p class="rd-sub">The order says ' + esc(first) + ' may not be home.</p>' : ''
      ]),
      actionbar: rdStepBar(rdTextBtn('No', 'agenda-said', { id: s.id, v: 'no' }),
        rdMain('Yes', 'agenda-said', { id: s.id, v: 'yes' }))
    };
  }

  /* D7. THE MOISTURE TEST. The words are the app's own (sop-data.js moistureExample), on a light card so they
     read in sun. "They didn't want to" is an answer too, recorded as such. */
  function rdMoisturePage(s) {
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Let them test the wood</h1>',
        /* HSF GIVES YOU (owner 2026-11-22): the meter HSF handed him at the barn is the one the customer uses. */
        '<p class="rd-sub" data-meter-line="1">Hand ' + esc(rdFirst(s)) + ' the HSF moisture meter. They pick any piece and take the reading themselves.</p>',
        '<p class="rd-label">Say something like this</p>',
        '<div class="rd-say" data-say="moisture">“' + esc(SOP.MESSAGES.moistureExample) + '”</div>',
        /* The old moisture step's own guidance (6de094f4), folded: a high reading, and rain. */
        '<details class="help" data-moisture-help="1"><summary>A piece reads high, or it is raining?</summary><div class="help-body">' +
          'If a piece reads high, consider recent rain or surface moisture, remove that piece from the delivery, and let them ' +
          'test another. If it is raining, explain that rain can temporarily affect surface readings.</div></details>'
      ]),
      actionbar: rdStepBar(
        rdTextBtn('They didn’t want to', 'rd-moisture', { id: s.id, v: 'declined' }),
        rdMain('They tested a piece', 'rd-moisture', { id: s.id, v: 'tested' }))
    };
  }

  /* D8. PLACEMENT. The customer's own note on the order, only when there is one. */
  function rdPlacementPage(s) {
    var first = rdFirst(s);
    var pl = stopPlacementNow(s);
    var note = pl.text;
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Put the wood where ' + esc(first) + ' showed you</h1>',
        note || pl.updated ? '<div class="rd-box' + (pl.updated ? ' rd-box--updated' : '') + '" data-placement-note="1"' +
          (pl.updated ? ' data-placement-updated="1"' : '') + '><span class="rd-note-label">' +
          (pl.updated ? 'Updated by HSF: where the wood goes' : esc(first) + '’s note on the order') + '</span><span class="rd-note-text">' +
          esc(note || 'HSF removed the placement note.') + '</span></div>' : '',
        /* Where to stack, as the customer photographed it (order-photos-1). */
        rdPhotosHtml(s, 'placement'),
        '<p class="rd-sub">If ' + esc(first) + ' showed you a different spot, use that spot.</p>'
      ]),
      actionbar: rdMain('It’s in the right spot', 'rd-placement', { id: s.id })
    };
  }

  /* D9. STACK AND COUNT. The counter starts at the expected number; the driver taps minus or plus, or taps the
     number and types it, and the button repeats the count so he confirms what he saw. The count is still the
     count the server prices and books (loads, one entry per section), a Freshman is still exact, a Senior is
     still three sections, and a custom or fill-my-space order is still final only when the customer says stop
     or the space is full. A count far from the target is told to the owners by the app itself. */
  function rdTargetFor(s, sec) {
    if (s.pkg === 'CUSTOM') {
      var est = 0;
      stopLines(s).forEach(function (l) {
        if (l.package === 'CUSTOM') est += (Number(l.customPieces) || 0) * (Number(l.quantity) || 1);
      });
      return est;
    }
    return stopTargetCount(s, stdPk(s)) || 0;
  }
  function rdCountValue(s, sec) {
    var d = s.flow.countDraft && s.flow.countDraft[sec];
    if (d !== undefined && d !== null && String(d).trim() !== '') {
      var n = parseInt(d, 10);
      return isFinite(n) && n >= 0 ? n : 0;
    }
    /* THE COUNT STARTS AT 0 AND COUNTS UP (owner 2026-10-20). It used to start at the expected number, and a driver
       who tapped up from there lost his place. What is already recorded is where it resumes. */
    return stopSectionTotal(s, sec);
  }
  /* ONE COUNTER DESIGN, EVERYWHERE (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: the stop, the barn
     load and the reload each had their own counter, one with +1 / +5 / +10, ADD TO TOTAL, SET TOTAL and two different
     resets). Every count is now this: minus, the number (tap it to type), plus; "N of target" under it; and one
     wheelbarrow at a time ("This wheelbarrow", Add), with the loads listed. What each one records is unchanged. */
  function oneCounterHtml(o) {
    var dataAttrs = function (d) {
      var out = '';
      Object.keys(d || {}).forEach(function (k) { out += ' data-' + k + '="' + esc(d[k]) + '"'; });
      return out;
    };
    return '<div class="rd-counter" data-counter="' + esc(o.key) + '"' + (o.scope ? ' data-counter-scope="' + esc(o.scope) + '"' : '') + '>' +
      btn('&minus;', o.adjAct, 'btn--ghost', Object.assign({}, o.data, { n: -1 })) +
      '<input type="number" inputmode="numeric" min="0" aria-label="' + esc(o.label || 'Pieces') + '"' + o.inputAttrs +
        ' value="' + o.value + '">' +
      btn('+', o.adjAct, 'btn--ghost', Object.assign({}, o.data, { n: 1 })) +
    '</div>' +
    (o.target ? '<p class="rd-of" data-of="' + esc(o.key) + '">' + o.value + ' of ' + o.target + '</p>' : '') +
    '<div class="rd-load"><input type="number" inputmode="numeric" min="1" id="' + esc(o.loadId) + '"' + (o.loadAttrs || '') +
      ' placeholder="This wheelbarrow" aria-label="Pieces in this wheelbarrow">' +
      '<button type="button" class="btn btn--ghost" data-act="' + esc(o.loadAct) + '"' + dataAttrs(o.loadData || o.data) + '>Add</button></div>' +
    (o.loads && o.loads.length ? '<p class="rd-sub small" data-loads="' + esc(o.key) + '">Loads: ' + o.loads.join(' + ') + '</p>' : '') +
    (o.extra || '');
  }
  function rdCounterHtml(s, sec) {
    var v = rdCountValue(s, sec);
    var target = s.pkg === 'CUSTOM' ? 0 : (sectionTargets(s, stdPk(s))[sec] || 0);
    return oneCounterHtml({
      key: String(sec), value: v, target: target && !isFillStop(s) ? target : 0, label: 'Pieces stacked',
      adjAct: 'rd-count-adj', data: { id: s.id, sec: sec },
      inputAttrs: ' data-bind="stop.' + esc(s.id) + '.flow.countDraft.' + sec + '"',
      loadId: 'rdload-' + s.id + '-' + sec, loadAct: 'rd-count-load',
      loads: (s.flow.rdLoads && s.flow.rdLoads[sec]) || []
    });
  }
  /* "Buy more, pay less" (the old Better Value card): a custom count close to the next package. Never forced. */
  function rdBetterValueHtml(s, total) {
    if (s.pkg !== 'CUSTOM' || isFillStop(s) || s.bvDismissed || total <= 0) return '';
    var bv = Pricing.betterValue(total, stdPk(s));
    if (!bv) return '';
    var label = SOP.PACKAGE_META[bv.pkg].label;
    return '<div class="rd-box" data-better-value="' + esc(bv.pkg) + '"><b>Better value:</b> add ' + bv.addPieces + ' piece' +
      (bv.addPieces === 1 ? '' : 's') + ' and it is a ' + esc(label) + ' for only $' + esc(money(fromCents(bv.addCents))) + ' more.' +
      '<div class="rd-two" style="margin-top:10px">' + rdQuiet('Upgrade to ' + esc(label), 'bv-upgrade', { id: s.id, v: bv.pkg }) +
      rdQuiet('Keep custom', 'bv-keep', { id: s.id }) + '</div></div>';
  }
  function rdCountTotal(s) {
    var t = 0;
    for (var i = 0; i < sectionCount(s); i++) t += rdCountValue(s, i);
    return t;
  }
  /* WHICH WOOD, AFTER THE FINAL COUNT AND BEFORE THE TOTAL (pay-wood-1, owner 2026-10-25: "when they're doing custom
     orders, they can choose: is it [secondary] wood or normal wood? That needs to pop up when they enter in the final
     number, when they go to get the total ... It needs to directly come to them before they can get the total.").
     A custom order is priced by the piece and the two woods have different pieces (210 normal or 160 secondary pieces
     on rev 7, 180 on rev 6, is a Junior's $295). wood-type-1 asked before the count; now the driver counts first, taps "Customer said stop: N
     stacked", and THIS one-question screen comes before anything else: the wood his load went out as (or the order's)
     is pre-selected, and he must tap one to go on. Nothing about money is on this screen. His answer prices the count
     (stdPk follows stopWood), goes out on DELIVERED / COMPLETE as wood_type, as before, and the payment page shows the
     total in that wood. Package stops never see it. */
  function woodAskDue(s) {
    var f = s.flow || {};
    return s.pkg === 'CUSTOM' && stopWoodMatters(s) && !!f.woodAsk && !f.customFinal;
  }
  function rdWoodPage(s) {
    var f = s.flow;
    var lit = woodNorm(f.woodPrev) || stopWood(s) || DEFAULT_WOOD;
    var pieces = rdCountTotal(s);
    var known = woodNorm(f.woodDoor) ? 'At the door you said ' + WOOD_WORDS[woodNorm(f.woodDoor)].toLowerCase() + '.'
      : loadWoodOf(stopLoad(s)) ? 'Your truck has ' + WOOD_WORDS[loadWoodOf(stopLoad(s))].toLowerCase() + '.'
      : 'The order says ' + WOOD_WORDS[approvedWoodOf(s)].toLowerCase() + '.';
    var big = function (w) {
      var on = w === lit;
      return btn(woodBtnName(w) +
        (on ? '<span class="small rd-wood-on" data-wood-preselected="1">Selected. Tap to confirm</span>' : ''),
        'rd-wood', (on ? 'btn--primary rd-main' : 'btn--ghost rd-quiet') + ' rd-wood-btn', { id: s.id, v: w });
    };
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1" data-wood-ask="1">Which wood did you stack?</h1>',
        '<p class="rd-addr">You stacked <b data-wood-ask-count="' + pieces + '">' + pieces + ' pieces</b>.</p>',
        '<p class="rd-sub" data-wood-known="' + lit + '">' + esc(known) + ' Tap the wood you stacked to see the total.</p>',
        '<div class="rd-wood-choice" data-wood-choice="1" data-wood-lit="' + lit + '">' + big('NORMAL') + big('MEXICAN') + '</div>',
        woodCallHtml()
      ]),
      actionbar: rdTextBtn('Fix the count', 'rd-wood-back', { id: s.id })
    };
  }
  function rdWoodLineHtml(s) {
    if (s.pkg !== 'CUSTOM' || !stopWoodMatters(s) || !s.flow.customFinal) return '';
    var w = stopWood(s) || DEFAULT_WOOD;
    return '<p class="rd-sub" data-wood="' + w + '"><b>' + esc(WOOD_WORDS[w]) + '</b> · ' + stdPk(s).JUNIOR.count +
      ' pieces is a Junior</p>';
  }
  /* "Priced at the secondary wood rate": the line under a counted custom total, once the wood is said. */
  function rdWoodRateHtml(s) {
    /* wood-early-1: a package stop says the wood it was stacked in (the door answer); the price is the package's. */
    if (s.pkg !== 'CUSTOM' && stopWoodMatters(s)) {
      var pw = stopWood(s) || DEFAULT_WOOD;
      var n = stopTotalPieces(s);
      return '<p class="rd-sub" data-pay-wood="' + pw + '"><b>' + esc(WOOD_WORDS[pw]) + '</b> \u00b7 ' +
        esc(itemsLabel(s) || pkgLabel(s)) + (n ? ', ' + n + ' pieces' : '') + '.</p>';
    }
    if (s.pkg !== 'CUSTOM' || !stopWoodMatters(s) || !customCountFinal(s)) return '';
    var w = stopWood(s) || DEFAULT_WOOD;
    return '<p class="rd-sub" data-pay-wood="' + w + '">' + stopTotalPieces(s) + ' pieces. Priced at the ' +
      (w === 'MEXICAN' ? 'secondary' : 'normal') + ' wood rate.</p>';
  }
  /* THE AGREED PRICE, SAID UNDER THE TOTAL (price-photo-1): what the owner agreed and, when the count differs, both
     figures, so the driver never has to work out why the number is not the count's. HSF is told either way. */
  function rdAgreedLineHtml(s) {
    if (s.pkg !== 'CUSTOM' || !customCountFinal(s) || s.complimentary) return '';
    var a = stopAgreedAtCount(s);
    if (!a || a.basis === 'COUNT') return '';
    var agreed = '$' + money(fromCents(a.agreed_cents));
    var words;
    if (a.basis === 'AGREED_PLUS_EXTRA') {
      words = agreed + ' agreed for ' + a.agreed_pieces + ' pieces + $' + money(fromCents(a.extra_cents)) + ' for the ' +
        a.extra_pieces + ' extra pieces = $' + money(fromCents(a.cents)) + '. HSF has been told.';
    } else if (a.short_pieces > 0) {
      words = 'The agreed price, ' + agreed + ', was for ' + a.agreed_pieces + ' pieces; you delivered ' + a.counted_pieces +
        '. Collect the agreed price. HSF has been told.';
    } else {
      words = 'The agreed price: ' + agreed + (a.agreed_pieces ? ' for ' + a.agreed_pieces + ' pieces' : '') + '.';
    }
    return '<p class="rd-sub" data-pay-agreed="' + a.basis + '">' + esc(words) + '</p>';
  }
  /* The count is final: what "Customer said stop" / "N stacked" always did (inside a withStop mutation). */
  function rdFinishCount(s, finalBy, total) {
    var f = s.flow;
    var sections = s.pkg === 'CUSTOM' ? 1 : sectionCount(s);
    if (total === undefined) { total = 0; for (var i = 0; i < sections; i++) total += stopSectionTotal(s, i); }
    if (s.pkg === 'CUSTOM') {
      f.customFinal = true;
      f.finalBy = finalBy === 'SPACE_FULL' && isFillStop(s) ? 'SPACE_FULL' : 'CUSTOMER_SAID_STOP';
      f.spaceFullAsk = false;
    }
    f.woodAsk = false;
    f.checks.delivered = true;
    f.checks.neat = true;
    var target = s.pkg === 'CUSTOM' ? 0 : sectionTargets(s, stdPk(s)).reduce(function (a, b) { return a + b; }, 0);
    if (target && materiallyOff(total, target) && f.countOffToldAt !== total) {
      f.countOffToldAt = total;
      sharedMirror('EXCEPTION', s, { severity: 'WARN', type: 'DRIVER_ISSUE',
        message: 'Count far from the package: ' + total + ' stacked, about ' + target + ' expected.' });
    }
    maybeRecordDelivered(s);
    /* STACKED (live-dispatch-1): the count's "420 stacked" IS the stacked tap, said once, for the speed report. */
    if (!f.stackedAt) {
      f.stackedAt = Date.now();
      sharedMirror('STACKED', s, { at: nowHHMM() }, { eventId: milestoneEventId(s, 'STACKED') });
    }
    rdAdvance(s);
  }
  /* THE JUNIOR GOAL ON THE STOP SCREEN (live-dispatch-1, owner 11/7: "Junior time is too long, especially unloading").
     A simple target and the minutes since he tapped I'm parked; past the goal the words change, gently: no buzzer,
     no red. START UNLOAD is one tap here; STACKED is the count's own button. Coaching only: nothing is planned from it. */
  function juniorGoalOf(s) {
    var lines = stopLines(s) || [];
    if (!lines.length || lines.some(function (l) { return String(l.package || '').toUpperCase() !== 'JUNIOR'; })) return null;
    var n = lines.reduce(function (a, l) { return a + (Number(l.quantity) || 1); }, 0);
    return n > 0 ? { juniors: n, minutes: JUNIOR_GOAL_MINUTES * n } : null;
  }
  var RD_GOAL_STEPS = { wood: 1, door: 1, agenda: 1, moisture: 1, placement: 1, count: 1, photomatch: 1, photo: 1, final: 1, video: 1 };
  function goalWords(goal, sinceMs) {
    var min = Math.max(0, Math.floor((Date.now() - Number(sinceMs)) / 60000));
    if (min >= goal.minutes) return { past: true, words: min + ' min so far. Past the goal: keep it steady and safe, and finish strong.' };
    return { past: false, words: min + ' min so far' + (goal.minutes - min <= 10 ? ', ' + (goal.minutes - min) + ' to go' : '') };
  }
  function rdGoalHtml(s) {
    var f = s && s.flow;
    if (!f || s.status !== 'PENDING' || !f.serviceStartedAt || !RD_GOAL_STEPS[f.step] || f.present === false) return '';
    var goal = juniorGoalOf(s);
    if (!goal) return '';
    var w = goalWords(goal, f.serviceStartedAt);
    var unloadBtn = !f.unloadStartedAt && !f.stackedAt && (f.step === 'wood' || f.step === 'door' || f.step === 'agenda' ||
      f.step === 'moisture' || f.step === 'placement' || f.step === 'count')
      ? btn('Start unloading', 'rd-unload-start', 'btn--ghost btn--sm rd-goal-btn', { id: s.id }) : '';
    return '<div class="rd-goal' + (w.past ? ' rd-goal--past' : '') + '" data-junior-goal="' + goal.minutes + '">' +
      '<p class="rd-goal-line"><strong>Goal: ' + goal.minutes + ' min for ' + (goal.juniors === 1 ? 'a Junior' : goal.juniors + ' Juniors') +
      '</strong></p><p class="rd-goal-clock" data-goal-clock="' + esc(String(f.serviceStartedAt)) + '" data-goal-min="' + goal.minutes + '">' +
      esc(w.words) + '</p>' +
      (f.unloadStartedAt && !f.stackedAt ? '<p class="rd-sub" data-unloading-since="1">Unloading since ' + esc(hhmmOf(f.unloadStartedAt)) + '</p>' +
        (undoLocked(s) ? '' : '<div data-undo="UNLOAD_STARTED">' + rdTextBtn('Not unloading yet? Undo', 'rd-undo-unload', { id: s.id }) + '</div>') : '') +
      unloadBtn + '</div>';
  }
  var goalClockInterval = null;
  function startGoalClockIfNeeded() {
    if (goalClockInterval) { clearInterval(goalClockInterval); goalClockInterval = null; }
    if (!document.querySelector('[data-goal-clock]')) return;
    goalClockInterval = setInterval(function () {
      var node = document.querySelector('[data-goal-clock]');
      if (!node) { clearInterval(goalClockInterval); goalClockInterval = null; return; }
      var w = goalWords({ minutes: Number(node.getAttribute('data-goal-min')) }, Number(node.getAttribute('data-goal-clock')));
      node.textContent = w.words;
      var box = node.parentNode;
      if (box && box.classList) box.classList.toggle('rd-goal--past', !!w.past);
    }, 20000);
  }
  /* CUSTOMER CANCELED OR REFUSED AT THE DOOR (live-dispatch-1): one quiet button on the pages before the wood is
     stacked, into its own short screen. */
  var RD_DOORCX_STEPS = { wood: 1, door: 1, agenda: 1, moisture: 1, placement: 1, count: 1 };
  function rdDoorCancelHtml(s) {
    var f = s && s.flow;
    if (!f || s.status !== 'PENDING' || !RD_DOORCX_STEPS[f.step] || isEarlierTrip(s)) return '';
    return btn('Customer canceled or refused', 'rd-doorcx-open', 'btn--quiet btn--sm rd-doorcx-link', { id: s.id });
  }
  /* NEVER STUCK ON A SCREEN (live-dispatch-1, owner 11/7: Barrett was stuck on "Call the customer" while the office was
     already texting Mr. Mullingham). Every step that waits on something outside his hands (a text or call to the customer, a
     photo, the video, showing them the result) has one quiet way forward that says why. The skip is recorded (a NOTE
     STEP_SKIPPED and an INFO problem for the Operator), and the stop goes on. Money, the count and the wood are not
     skippable: each already has its own answer for "it did not happen" (Didn't pay, will pay later, the counter). */
  var RD_SKIPPABLE = { navigate: 'the arrival text', absent: 'the not-home text', photomatch: 'the photo match',
    photo: 'the after photo', final: 'showing them the result', video: 'the video' };
  var RD_SKIP_REASONS = {
    contact: [['OFFICE', 'The office is handling it'], ['NO_PHONE', 'No working phone number'], ['ASKED_NOT', 'Customer asked us not to'], ['OTHER', 'Something else']],
    photo: [['CAMERA', 'Phone camera not working'], ['NO_PHOTOS', 'Customer did not want photos'], ['DARK', 'Too dark to see'], ['OTHER', 'Something else']],
    show: [['LEFT', 'Customer left or went inside'], ['NOT_NEEDED', 'Customer said no need'], ['OTHER', 'Something else']]
  };
  function skipKind(step) { return step === 'navigate' || step === 'absent' ? 'contact' : step === 'final' ? 'show' : 'photo'; }
  function rdSkipHtml(s) {
    var f = s && s.flow;
    if (!f || s.status !== 'PENDING' || !RD_SKIPPABLE[f.step] || (f.skipped && f.skipped[f.step])) return '';
    if (stepGate(s).ok) return '';
    if (f.step === 'navigate' && (f.startedDriving || f.etaTextSent)) return '';
    return btn(f.step === 'navigate' || f.step === 'absent' ? 'Office is handling it / Skip the text' : 'Can\u2019t do this? Skip it and say why',
      'rd-skip-step', 'btn--quiet btn--sm rd-skip-link', { id: s.id, step: f.step });
  }
  function recordSkip(s, step, code, words) {
    var f = s.flow;
    if (!f.skipped) f.skipped = {};
    var label = (RD_SKIP_REASONS[skipKind(step === 'CALL' ? 'navigate' : step)].filter(function (r) { return r[0] === code; })[0] || [code, code])[1];
    f.skipped[step] = { code: code, words: words || '', at: Date.now() };
    var what = step === 'CALL' ? 'the call' : (RD_SKIPPABLE[step] || step);
    sharedMirror('NOTE', s, { kind: 'STEP_SKIPPED', step: step, reason_code: code, reason: label + (words ? ': ' + words : ''),
      at: new Date().toISOString() }, { eventId: milestoneEventId(s, 'SKIP_' + step) });
    sharedMirror('EXCEPTION', s, { severity: 'INFO', type: 'STEP_SKIPPED',
      message: 'Skipped ' + what + ' at ' + (s.name || 'a stop') + ': ' + label + (words ? ' (' + words + ')' : '') + '.' },
      { eventId: milestoneEventId(s, 'SKIPX_' + step) });
  }
  function rdOfficeHtml(s) {
    if (!s || !s.officeContact) return '';
    return '<div class="rd-box rd-office" data-office-contact="1"><p class="rd-strong">Office is in touch with ' + esc(rdFirst(s)) +
      '. Just deliver.</p><p class="rd-sub">No text or call from you. (' + esc(s.officeContact) + ')</p></div>';
  }
  /* WHICH WOOD ARE YOU STACKING? ASKED AT THE DOOR, BEFORE THE STACKING (wood-early-1, owner 2026-10-26: "the piece
     count for each one is going to change"). Right after "I'm parked", before he walks up: one question, the wood
     his load went out as (else the order's) pre-selected, and he taps one to go on. From then on every piece target
     he sees (the count page's "about N pieces", the photo match, the custom count's question after the final number)
     is in that wood: stopWood reads flow.woodDoor. The answer rides every stop event as wood_type and is said once
     as a NOTE (WOOD_AT_DOOR, stage BEFORE_STACKING). Package prices never change with the wood. */
  function woodDoorApplies(s) {
    return !!s && stopWoodMatters(s);
  }
  function woodDoorDue(s) {
    var f = s.flow || {};
    return woodDoorApplies(s) && !woodNorm(f.woodDoor) && !f.customFinal && !f.woodAsk &&
      stopTotalPieces(s) === 0 && rdCountTotal(s) === 0;
  }
  function woodPiecesWords(s, w) {
    var pk = pkForWood(s, w);
    if (!pk || !pk.JUNIOR) return '';
    if (s.pkg === 'CUSTOM') return 'A Junior is about ' + pk.JUNIOR.count + ' pieces';
    var t = stopTargetCount(s, pk);
    if (!t) return '';
    return (s.pkg === 'FRESHMAN' ? 'Exactly ' : 'About ') + sectionTargetsWords(sectionTargets(s, pk)) + ' pieces';
  }
  function rdWoodDoorPage(s) {
    var f = s.flow;
    var lit = woodNorm(f.woodDoor) || stopWood(s) || approvedWoodOf(s);
    var loadW = loadWoodOf(stopLoad(s));
    var known = loadW ? 'Your truck has ' + WOOD_WORDS[loadW].toLowerCase() + '.'
      : 'The order says ' + WOOD_WORDS[approvedWoodOf(s)].toLowerCase() + '.';
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1" data-wood-door="1">Which wood are you stacking?</h1>',
        '<p class="rd-sub" data-wood-known="' + lit + '">' + esc(known) + ' The piece count is different for each wood.</p>',
        woodChoiceHtml('door', lit, 'rd-wood-door', { id: s.id }, function (w) { return woodPiecesWords(s, w); }),
        woodCallHtml()
      ]),
      actionbar: ''
    };
  }
  /* The two wood buttons, Normal then Secondary, each with its piece words; `lit` is pre-selected ("Tap to confirm"),
     '' lights neither. One builder for the door page and the Help custom counter (wood-practice-1). */
  function woodChoiceHtml(kind, lit, act, data, piecesFn) {
    var big = function (w) {
      var on = w === lit;
      var pcs = piecesFn ? piecesFn(w) : '';
      var d = {};
      Object.keys(data || {}).forEach(function (k) { d[k] = data[k]; });
      d.v = w;
      return btn(woodBtnName(w) +
        (pcs ? '<span class="small" data-wood-pieces="' + w + '">' + esc(pcs) + '</span>' : '') +
        (on ? '<span class="small rd-wood-on" data-wood-preselected="1">' + (kind === 'calc' ? 'Selected' : 'Selected. Tap to confirm') + '</span>' : ''),
        act, (on ? 'btn--primary rd-main' : 'btn--ghost rd-quiet') + ' rd-wood-btn', d);
    };
    return '<div class="rd-wood-choice" data-wood-choice="' + kind + '" data-wood-lit="' + (lit || '') + '">' +
      big('NORMAL') + big('MEXICAN') + '</div>';
  }
  function rdCountPage(s) {
    if (woodAskDue(s)) return rdWoodPage(s);
    if (woodDoorDue(s)) return rdWoodDoorPage(s);
    var f = s.flow;
    var sections = s.pkg === 'CUSTOM' ? 1 : sectionCount(s);
    var targets = s.pkg === 'CUSTOM' ? [rdTargetFor(s, 0)] : sectionTargets(s, stdPk(s));
    var target = targets.reduce(function (a, b) { return a + b; }, 0);
    var total = 0, i;
    for (i = 0; i < sections; i++) total += rdCountValue(s, i);
    var what = s.pkg === 'CUSTOM'
      ? (isFillStop(s) ? 'Fill the space. Count what you stack.' : 'Stack until the customer says stop. Count what you stack.')
      : 'This trip: <b>' + esc(itemsLabel(s) || pkgLabel(s)) + '</b>' +
        /* wood-at-barn-1: "Junior · Mexican wood · about N pieces" (N from the revision), the wood his load went out as. */
        (stopWoodMatters(s) ? ' · <span data-stop-wood="' + (stopWood(s) || DEFAULT_WOOD) + '">' + esc(WOOD_WORDS[stopWood(s) || DEFAULT_WOOD]) + '</span>' +
          (target ? ' · about <b>' + sectionTargetsWords(targets) + ' pieces</b>' : '')
          : (target ? ', about <b>' + sectionTargetsWords(targets) + ' pieces</b>' : '')) + '.';
    if (s.pkg === 'FRESHMAN') what = 'This trip: <b>' + esc(pkgLabel(s)) + '</b>, exactly <b>' + target + ' pieces</b>.';
    /* loading-clarity-1: a Senior delivery says so at the door, with its own count off the SENIOR pile. */
    if (s.seniorDelivery) what = 'This trip: <b data-senior-door="1">' + esc(seniorWords(s)) + '</b>.';
    var counters = '';
    for (i = 0; i < sections; i++) {
      counters += (sections > 1 ? '<p class="rd-counter-lbl">Section ' + (i + 1) + ' of ' + sections + '</p>' : '') +
        rdCounterHtml(s, i);
    }
    var exactOff = s.pkg === 'FRESHMAN' && total !== target;
    var main;
    if (s.pkg === 'CUSTOM' && isFillStop(s)) {
      main = rdStepBar(rdTextBtn('Customer said stop: ' + total, 'rd-count-done', { id: s.id, v: 'CUSTOMER_SAID_STOP' }),
        rdMain('Space full: ' + total + ' stacked', 'rd-count-done', { id: s.id, v: 'SPACE_FULL' }, total <= 0, 'Count what you stack first.'));
    } else if (s.pkg === 'CUSTOM') {
      main = rdMain('Customer said stop: ' + total + ' stacked', 'rd-count-done', { id: s.id, v: 'CUSTOMER_SAID_STOP' }, total <= 0, 'Count what you stack first.');
    } else {
      main = rdMain(total + ' stacked', 'rd-count-done', { id: s.id }, total <= 0 || exactOff,
        total <= 0 ? 'Count what you stack first.' : 'A Freshman is exactly ' + target + ' pieces.');
    }
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Stack and count</h1>',
        isFillStop(s) ? fillTargetHtml(s) : '<p class="rd-addr">' + what + '</p>',
        rdWoodLineHtml(s),
        '<p class="rd-label" style="margin-top:8px">How many did you stack?</p>',
        counters,
        rdBetterValueHtml(s, total),
        s.pkg === 'CUSTOM' && f.customFinal
          ? '<p class="rd-sub">Final count recorded: ' + stopSectionTotal(s, 0) + ' pieces. Change it above if it is wrong.</p>' : ''
      ]),
      actionbar: main
    };
  }

  /* THE PHOTO MATCH (driver-parity-1). The customer is buying the amount in the official photo, so the finished
     wood is compared with it before the customer sees it: volume, never stack shape. A count far from the target
     asks for a recount first, as it always did. A Senior is three Junior sections, each matched. */
  function rdPhotoMatchPage(s) {
    var f = s.flow;
    var pkgs = stopPhotoPackages(s);
    var primary = pkgs.length ? pkgs[0] : s.pkg;
    var meta = SOP.PACKAGE_META[primary] || SOP.PACKAGE_META[s.pkg];
    var label = s.pkg === 'SENIOR' ? 'Junior' : (meta ? meta.label : '');
    var sections = sectionCount(s);
    var target = stopTargetCount(s, stdPk(s));
    var photos = (pkgs.length > 1 ? pkgs : [primary]).map(function (k) {
      var m = SOP.PACKAGE_META[k] || meta;
      var l = k === 'SENIOR' ? 'Junior' : m.label;
      return '<figure class="refphoto rd-ref"><img src="' + m.photo + '" alt="Official ' + esc(l) +
        ' package reference photo"><figcaption class="refphoto-cap">Official ' + esc(l) + '</figcaption></figure>';
    }).join('');
    var recheck = '';
    for (var i = 0; i < sections; i++) {
      if (f.visual[i] === 'RECHECK') {
        recheck += rdBanner('recheck', 'Count again' + (sections > 1 ? ', section ' + (i + 1) : ''),
          'You recorded ' + stopSectionTotal(s, i) + '. About ' + target + ' is expected. Count again and look again.',
          rdQuiet('I rechecked. It matches', 'visual-confirm', { id: s.id, sec: i }));
      }
    }
    var adjusting = [0, 1, 2].some(function (i) { return f.visual[i] === 'ADJUST' || f.visual[i] === 'MORE' || f.visual[i] === 'LESS'; });
    var ticks = '';
    if (sections > 1) {
      for (var j = 0; j < sections; j++) {
        ticks += rdTick('vis' + j, 'Section ' + (j + 1) + ' matches the Junior photo', f.visual[j] === 'MATCHES', 'visual-set',
          { id: s.id, sec: j, v: 'MATCHES' });
      }
    }
    var ok = visualSatisfied(s);
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">' + (sections > 1 ? 'Does each section look like the photo?' : 'Does it look like the photo?') + '</h1>',
        photos,
        '<p class="rd-sub">The amount of wood, not the shape of the stack. Short? Add wood. Not sure? A little generous beats short.</p>',
        adjusting ? '<p class="rd-strong" data-adjust="1">Add wood until it matches' + (sections > 1 ? '' : ', then tap It matches') + '.</p>' : '',
        recheck,
        ticks ? '<div class="rd-ticks" data-match="sections">' + ticks + '</div>' : ''
      ]),
      actionbar: sections > 1
        ? rdMain('Done, next', 'step-next', { id: s.id }, !ok, 'Tick each section that matches the photo.')
        : (f.visual[0] === 'RECHECK'
            ? rdStepBar(rdTextBtn('Fix the count', 'step-back', { id: s.id }), rdMain('I rechecked. It matches', 'visual-confirm', { id: s.id, sec: 0 }))
            : rdStepBar(rdTextBtn('It looks short. I’ll add wood', 'visual-set', { id: s.id, sec: 0, v: 'ADJUST' }),
                rdMain(pkgs.length > 1 ? 'It matches the photos' : 'It matches the ' + esc(label) + ' photo', 'visual-set', { id: s.id, sec: 0, v: 'MATCHES' })))
    };
  }

  /* CLEAN UP, THEN THE AFTER PHOTO (driver-parity-1; owner 2026-10-20: an after photo of the finished stack at
     every stop). One tap opens the camera, a retake is one more tap, and the photo is recorded against the stop
     (a PHOTO event, the checkpoint's photo status and COMPLETE's photo_sent, the same facts the old completion
     photo wrote). */
  /* THE STACK PHOTO SAVES ITSELF TO HSF (price-photo-1, Driver 4.39.0; owner Bray 2026-11-09: "make it so they can just
     press a button and it takes that photo... it saves automatically to the app and doesn't even need to be sent to
     us"). The picture used to stay on this phone, in this page's memory, until the driver texted it to the owner or
     tapped "I texted it"; a reload, iOS closing the app or no signal at the house lost it, and 11 of the 11/7-11/8
     stops never reached the owner. Now "Take stack photo" opens the camera and the photo goes straight into the
     phone's photo queue (driver-sync.mjs createStackPhotoQueue, IndexedDB: it survives a reload), shrunk to a 1600 px JPEG, and is sent to
     HSF on its own until HSF has it (POST /api/driver/stop-photos/:stopId). When HSF has it the stop records
     photoSent (COMPLETE's photo_sent) and a PHOTO event saying stored HSF. Bray and Lyle see it on the Operator's day
     screen and the order sheet. Texting it is only the way out when HSF refuses the photo (the reason is shown) or
     the stop is not one HSF sent. */
  var rdPhotoFiles = {};
  var rdPhotoUrls = {};
  var STACK_PHOTO_EDGE = 1600;
  function rdCameraButton(s, label, cls) {
    return '<label class="btn ' + cls + ' rd-cam" data-cam="' + esc(s.id) + '">' + label +
      '<input type="file" accept="image/*" capture="environment" class="rd-cam-input" data-photo-stop="' + esc(s.id) + '"></label>';
  }
  function rdPhotoThumb(s) {
    var file = rdPhotoFiles[s.id];
    if (file && !rdPhotoUrls[s.id]) {
      try { rdPhotoUrls[s.id] = URL.createObjectURL(file); } catch (e) { rdPhotoUrls[s.id] = ''; }
    }
    var at = s.flow.afterPhotoAt ? fmtClock(s.flow.afterPhotoAt) : '';
    return rdPhotoUrls[s.id]
      ? '<figure class="rd-thumb" data-after-photo="1"><img src="' + esc(rdPhotoUrls[s.id]) + '" alt="After photo of ' + esc(s.name || 'this stop') + '"></figure>'
      : '<p class="rd-sub" data-after-photo="1">After photo taken' + (at ? ' at ' + esc(at) : '') + '.</p>';
  }
  function rdCanShareFile(file) {
    try { return !!(file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })); }
    catch (e) { return false; }
  }
  /* Whether this stop's photo can go to HSF by itself: a stop HSF sent, a paired phone, not practice or preview. */
  function stackPhotoAuto(s) {
    return !!(s && s.sharedStopId && !practiceState.active && !previewMode() &&
      window.HSF && HSF.shared && HSF.shared.stackPhotoAdd && HSF.shared.enabled && HSF.shared.enabled());
  }
  /* What this stop's photos are doing: SAVED (HSF has the latest), SAVING (waiting for signal or sending), REFUSED (HSF
     will not take it: text it), or '' (not taken, or not a photo HSF can save). */
  function stackPhotoStatus(s) {
    if (!s || !s.flow || !s.flow.checks.photo || !s.flow.stackPhotoId) return '';
    var st = window.HSF && HSF.shared && HSF.shared.stackPhotoState ? HSF.shared.stackPhotoState(s.id) : null;
    if (s.flow.stackPhotoSavedId === s.flow.stackPhotoId) return 'SAVED';
    if (st && st.sentIds && st.sentIds.indexOf(s.flow.stackPhotoId) !== -1) return 'SAVED';
    if (st && st.refused && !st.queued) return 'REFUSED';
    return 'SAVING';
  }
  /* The camera's picture, made small enough to send on one bar of signal: the long edge 1600 px, JPEG. A phone that
     cannot draw it sends the original, and HSF says if that is not a photo it can keep. */
  function shrinkStackPhoto(file) {
    return new Promise(function (resolve) {
      var done = function () {
        file.arrayBuffer ? file.arrayBuffer().then(function (buf) {
          resolve({ data: buf, type: file.type || 'image/jpeg', width: null, height: null });
        }, function () { resolve(null); }) : resolve(null);
      };
      var src;
      try { src = URL.createObjectURL(file); } catch (e) { done(); return; }
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          var k = Math.min(1, STACK_PHOTO_EDGE / Math.max(w, h || 1));
          var cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
          var c = document.createElement('canvas');
          c.width = cw; c.height = ch;
          var g = c.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, cw, ch);
          g.drawImage(img, 0, 0, cw, ch);
          try { URL.revokeObjectURL(src); } catch (e) { /* gone */ }
          c.toBlob(function (b) {
            if (!b || !b.arrayBuffer) { done(); return; }
            b.arrayBuffer().then(function (buf) { resolve({ data: buf, type: 'image/jpeg', width: cw, height: ch }); }, done);
          }, 'image/jpeg', 0.82);
        } catch (e) { done(); }
      };
      img.onerror = function () { try { URL.revokeObjectURL(src); } catch (e) { /* gone */ } done(); };
      img.src = src;
    });
  }
  /* A PHOTO TAKEN IS RECORDED THE WAY THE OLD COMPLETION PHOTO WAS: checks.photo (the checkpoint's photo status and
     the step gate), photoSent when it reaches the owner (COMPLETE's photo_sent), plus a PHOTO event on the stop
     (an event type the server has always accepted) saying when it was taken and whether it was a retake. */
  function rdTakePhoto(id, file) {
    var s = getStop(id);
    if (!s || !file) return;
    rdPhotoFiles[id] = file;
    if (rdPhotoUrls[id]) { try { URL.revokeObjectURL(rdPhotoUrls[id]); } catch (e) { /* gone */ } rdPhotoUrls[id] = ''; }
    var f = s.flow;
    f.checks.photo = true;
    f.afterPhotoAt = Date.now();
    f.afterPhotoCount = (f.afterPhotoCount || 0) + 1;
    f.photoSent = false;
    var auto = stackPhotoAuto(s);
    /* price-photo-1: the photo's own id, made now, so the queue, HSF and this stop all name the same photo. */
    f.stackPhotoId = auto ? 'sp-' + s.id.replace(/[^A-Za-z0-9_-]/g, '').slice(-24) + '-' + f.afterPhotoAt.toString(36) + '-' + f.afterPhotoCount : null;
    sharedMirror('PHOTO', s, { kind: 'AFTER', taken_at: new Date(f.afterPhotoAt).toISOString(), content_type: file.type || '',
      bytes: file.size || 0, retake: f.afterPhotoCount > 1, sent_to_owner: false, stored: auto ? 'QUEUED' : 'PHONE',
      photo_id: f.stackPhotoId || undefined },
      { eventId: milestoneEventId(s, 'PHOTO') + '-' + f.afterPhotoCount });
    saveShift();
    sharedCheckpoint('STEP', s);
    render();
    if (!auto) return;
    var photoId = f.stackPhotoId, takenAt = new Date(f.afterPhotoAt).toISOString();
    shrinkStackPhoto(file).then(function (shrunk) {
      if (!shrunk) throw new Error('This phone could not read the photo.');
      return HSF.shared.stackPhotoAdd({ id: photoId, stopId: s.id, sharedStopId: s.sharedStopId, data: shrunk.data,
        type: shrunk.type, width: shrunk.width, height: shrunk.height, takenAt: takenAt });
    }).then(function () { renderIfIdleNow(); }, function (e) {
      /* It could not even be kept on the phone: the old way out (text it) is what the page offers. */
      withStop(s.id, function (st) { if (st.flow.stackPhotoId === photoId) { st.flow.stackPhotoId = null; st.flow.stackPhotoError = String((e && e.message) || e); } });
    });
  }
  function renderIfIdleNow() { try { if (window.HSFApp && window.HSFApp.renderIfIdle) window.HSFApp.renderIfIdle(); } catch (e) { /* next render */ } }
  function rdMarkPhotoSent(s, saved) {
    if (!s || s.flow.photoSent) return;
    s.flow.photoSent = true;
    sharedMirror('PHOTO', s, saved
      ? { kind: 'AFTER', sent_to_owner: true, stored: 'HSF', photo_id: saved.photoId || null, client_photo_id: saved.id, at: new Date().toISOString() }
      : { kind: 'AFTER', sent_to_owner: true, at: new Date().toISOString() },
      { eventId: milestoneEventId(s, 'PHOTO') + '-sent-' + (s.flow.afterPhotoCount || 1) });
  }
  /* HSF has a stack photo (driver-shared's queue says so): the stop's photo is sent, with no tap from the driver. An
     older photo of the same stop (before a retake) still counts as saved, but only the latest one closes the step. */
  function stackPhotoSent(rec) {
    if (!rec || !rec.stopId) return;
    var s = getStop(rec.stopId);
    if (!s) return;
    /* Said again on every queue refresh (a reload between HSF's answer and this): only the first one writes. */
    if (s.flow.stackPhotoSavedId === rec.id && s.flow.photoSent) return;
    if (s.flow.stackPhotoId && rec.id !== s.flow.stackPhotoId) return;
    withStop(s.id, function (st) {
      if (st.flow.stackPhotoId && rec.id !== st.flow.stackPhotoId) return;
      st.flow.stackPhotoSavedId = rec.id;
      rdMarkPhotoSent(st, rec);
    });
  }
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains('rd-cam-input')) return;
    var file = t.files && t.files[0];
    if (file) rdTakePhoto(t.getAttribute('data-photo-stop'), file);
  });
  function rdPhotoPage(s) {
    var f = s.flow;
    var owner = settings.operatorPhone || '(404) 555-0188';
    var taken = !!f.checks.photo;
    var file = rdPhotoFiles[s.id];
    var auto = stackPhotoAuto(s);
    var st = stackPhotoStatus(s);
    var sendHtml = '';
    if (taken && st === 'SAVED') {
      sendHtml = '<p class="rd-sub rd-saved" data-photo-saved="1"><b>Saved to HSF.</b> Bray and Mr. Ashcroft can see it. Nothing to send.</p>';
    } else if (taken && st === 'SAVING') {
      sendHtml = '<p class="rd-sub" data-photo-saving="1"><b>Saving to HSF.</b> It finishes on its own, even with no signal ' +
        'right now. Nothing to send. Keep going.</p>';
    } else if (taken && practiceState.active) {
      sendHtml = '<p class="rd-sub" data-photo-practice="1">PRACTICE: on a route this photo saves to HSF by itself. Nothing to send.</p>';
    } else if (taken) {
      var st2 = window.HSF && HSF.shared && HSF.shared.stackPhotoState ? HSF.shared.stackPhotoState(s.id) : null;
      var why = (st2 && st2.lastError) || f.stackPhotoError || '';
      sendHtml = f.photoSent
        ? '<p class="rd-sub" data-photo-sent="1">Sent to the owner.</p>'
        : (st === 'REFUSED' || f.stackPhotoError
            ? '<p class="rd-sub" data-photo-refused="1">HSF could not save this photo' + (why ? ' (' + esc(String(why).replace(/^[A-Z_]+: ?/, '')) + ')' : '') +
              '. Text it to the owner instead.</p>'
            : '<p class="rd-sub" data-photo-sent="0">Not sent to the owner yet. Send it now, or when you have signal.</p>') +
          (rdCanShareFile(file) ? rdQuiet('Send it to the owner', 'rd-photo-send', { id: s.id }) : '') +
          rdTextBtn('I texted it to the owner (' + esc(owner) + ')', 'rd-photo-sent', { id: s.id });
    }
    var label = 'Take stack photo';
    var bar;
    if (!f.checks.cleanup) bar = rdMain(label, 'noop', null, true, 'Tick \u201cI cleaned up\u201d first.');
    else if (!taken) bar = rdCameraButton(s, label, 'btn--primary rd-main');
    else bar = rdStepBar(rdCameraButton(s, 'Retake the photo', 'btn--quiet rd-text'), rdMain('Next', 'step-next', { id: s.id }));
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Clean up, then take the stack photo</h1>',
        '<p class="rd-sub">Blow or sweep the bark and chips off the stack, where you unloaded, and the path.</p>',
        rdTick('cleanup', 'I cleaned up with my blower or broom', !!f.checks.cleanup, 'flow-work-check', { id: s.id }),
        '<p class="rd-label" style="margin-top:12px">Then one photo of the finished stack</p>',
        taken ? rdPhotoThumb(s) : '<p class="rd-sub">The whole stack, in good light. ' +
          (auto || practiceState.active ? 'It saves to HSF by itself. You never have to send it.' : 'It goes to the owner.') + '</p>',
        sendHtml
      ]),
      actionbar: bar
    };
  }

  /* SHOW THE CUSTOMER THE RESULT (driver-parity-1). The agenda promises "after you're 100% satisfied, we'll collect
     payment", so the finished wood is shown before the money, with one true thing done beyond the job. */
  function rdFinalPage(s) {
    var first = rdFirst(s);
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Show ' + esc(first) + ' the finished wood</h1>',
        '<div class="rd-say" data-say="final">Show them the stack. Tell them one true thing you did beyond the job: ' +
          'a neat, steady stack, the wood off the ground, the area cleaned, a problem solved. Make reasonable changes until they are happy.</div>'
      ]),
      actionbar: rdStepBar(rdTextBtn(esc(first) + ' says it looks wrong or short', 'qt-dispute', { id: s.id }),
        rdMain(esc(first) + ' is happy with it', 'rd-shown', { id: s.id }))
    };
  }

  /* THE EXTRA WORK, TIMED (extra-work-hourly-1). One page, one main button: Start the timer -> Stop the timer -> Next.
     "Type the minutes instead" is the small way out (he forgot to start it, or timed it on his watch). The clock on
     screen ticks; the time itself is the two stamps, so a locked phone or a closed app loses nothing. */
  function rdExtraWorkPage(s) {
    var x = stopExtraWork(s);
    var f = s.flow;
    var first = rdFirst(s);
    if (!x) return rdNoPayPage(s);
    var running = extraTimerRunning(s);
    var m = stopExtraMinutes(s);
    var typing = !!f.extraTyping;
    var g = stepGate(s);
    var head = [
      stepLabelHtml(s),
      '<h1 class="rd-h1" data-extra-page="1">Extra work</h1>',
      '<p class="rd-big" data-extra-desc="1">' + esc(x.description) + '</p>',
      '<p class="rd-sub" data-extra-rate="' + esc(x.rateCents) + '">' + esc(rateWords(x.rateCents)) +
        (x.estimateMinutes ? ', about ' + esc(Pricing.minutesWords(x.estimateMinutes)) : '') + '. ' + esc(first) +
        ' agreed to it. It is added to what they owe.</p>'
    ];
    var body = [], bar;
    if (typing) {
      body.push(field('Minutes worked', textInput('stop.' + s.id + '.flow.extraTyped', f.extraTyped,
        { inputmode: 'numeric', placeholder: '73, or 1:13' })));
      var tm = parseWorkMinutes(f.extraTyped);
      body.push('<p class="rd-sub" data-extra-charge="' + (tm === null ? '' : Pricing.extraWorkCents(x.rateCents, tm)) + '">' +
        (tm === null ? 'Type the minutes the extra work took.'
          : esc(Pricing.minutesWords(tm) + ' at ' + rateWords(x.rateCents) + ' = $' +
              money(fromCents(Pricing.extraWorkCents(x.rateCents, tm))).replace(/\.00$/, ''))) + '</p>');
      bar = rdStepBar(rdTextBtn('Use the timer instead', 'xw-start', { id: s.id }),
        rdMain('Next', rdNextAct(s), { id: s.id }, !g.ok, g.why));
    } else if (running) {
      body.push('<p class="rd-money" id="xwClock" data-extra-running="1" data-since="' + esc(f.extraStartedAt) + '">' +
        esc(clockSince(f.extraStartedAt)) + '</p>');
      body.push('<p class="rd-sub">Started at ' + esc(fmtTime12(hhmmOf(f.extraStartedAt))) + '. Stop it when the work is done.</p>');
      bar = rdStepBar(rdTextBtn('Type the minutes instead', 'xw-type', { id: s.id }),
        rdMain('Stop the timer', 'xw-stop', { id: s.id }));
    } else if (m !== null) {
      body.push('<p class="rd-money" data-extra-minutes="' + esc(m) + '">' + esc(Pricing.minutesWords(m)) + '</p>');
      body.push('<p class="rd-sub" data-extra-charge="' + esc(stopExtraCents(s)) + '">' + esc(extraWorkWords(s)) + ', added to what ' +
        esc(first) + ' owes.</p>');
      bar = rdStepBar(rdTextBtn('Change the time', 'xw-type', { id: s.id }), rdMain('Next', rdNextAct(s), { id: s.id }, !g.ok, g.why));
    } else {
      body.push('<p class="rd-sub">Start the timer when you start the extra work.</p>');
      bar = rdStepBar(rdTextBtn('Type the minutes instead', 'xw-type', { id: s.id }),
        rdMain('Start the timer', 'xw-start', { id: s.id }));
    }
    return { html: rdPage('', head.concat(body)), actionbar: bar };
  }
  /* "0:12:34" since a stamp. */
  function clockSince(at) {
    var ms = Math.max(0, Date.now() - Number(at || Date.now()));
    var sec = Math.floor(ms / 1000);
    return Math.floor(sec / 3600) + ':' + pad2(Math.floor(sec / 60) % 60) + ':' + pad2(sec % 60);
  }
  function hhmmOf(ms) { var d = new Date(Number(ms)); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  var xwClockInterval = null;
  /* The barn countdown on Home moves on its own (on-time-1): the words only, every 20 seconds, never a full render. */
  var barnClockInterval = null;
  function startBarnClockIfNeeded() {
    if (barnClockInterval) { clearInterval(barnClockInterval); barnClockInterval = null; }
    if (!document.querySelector('[data-barn-countdown]')) return;
    barnClockInterval = setInterval(function () {
      var node = document.querySelector('[data-barn-countdown]');
      if (!node) { clearInterval(barnClockInterval); barnClockInterval = null; return; }
      var cd = barnCountdown(Number(node.getAttribute('data-barn-countdown')));
      if (!cd) return;
      node.textContent = cd.words;
      node.classList.toggle('rd-countdown--late', !!cd.late);
    }, 20000);
  }
  function startExtraClockIfNeeded() {
    if (xwClockInterval) { clearInterval(xwClockInterval); xwClockInterval = null; }
    if (!el('xwClock')) return;
    xwClockInterval = setInterval(function () {
      var live = el('xwClock');
      if (!live) { clearInterval(xwClockInterval); xwClockInterval = null; return; }
      live.textContent = clockSince(live.getAttribute('data-since'));
    }, 1000);
  }

  /* D10. AN EARLIER TRIP (or a free stop) COLLECTS NOTHING. One sentence instead of NO PAYMENT in three places. */
  function rdNoPayPage(s) {
    var earlier = isEarlierTrip(s) || laterTripFollows(s);
    var part = isEarlierTrip(s) && isSplitPart(s);
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1" data-nopay="1">' + (part ? 'No payment at this stop.' : earlier ? 'No payment this trip.' : 'No payment due.') + '</h1>',
        '<p class="rd-big">' + (part ? esc(splitCollector(s)) + ' collects the payment for the whole order.'
          : earlier ? 'Payment is on the last trip.' : 'There is nothing to collect at this stop.') + '</p>'
      ]),
      actionbar: rdMain('Next', rdNextAct(s), { id: s.id })
    };
  }

  /* D11. PAYMENT ON THE LAST TRIP. What they owe, how they paid, one button that names the answer. The same
     payment milestone as before leaves the phone when he moves on. Venmo and Zelle still show their own code,
     and Zelle still needs the recipient name confirmed before it counts (a wrong recipient is a wrong account).
     An amount actually seen, and a tip, are optional and folded away, exactly as optional as they were. */
  /* Cash with no amount said (driver-walkthrough-fixes-1). */
  function cashAmountMissing(s) {
    return !!(s && s.result && s.result.payMethod === 'CASH' && paymentDue(s) &&
      String(s.result.amountCollected || '').trim() === '');
  }
  var RD_PAY = [
    ['CASH', 'Cash', 'Paid in cash'], ['CHECK', 'Check', 'Paid by check'], ['VENMO', 'Venmo', 'Paid by Venmo'],
    ['ZELLE', 'Zelle', 'Paid by Zelle'], ['UNPAID', 'Didn’t pay', 'Didn’t pay']
  ];
  /* PAID TWO WAYS (split-pay-1, Ansel Dalvane 11/24: "A customer split his payment with cash and Venmo. Make it on the
     app to where I can enter that in."). Not one of the five: a quiet "Paid two ways?" under them, so one way stays the
     default. He types what they handed over each way (tip included) and the tip once; pricing.js splitPayment (the
     server runs the same call) takes the tip out of the cash first and says what he hands in. Offline like any payment:
     the PAYMENT event carries the lines and waits in the queue. */
  var SPLIT_WAYS = [['CASH', 'Cash'], ['VENMO', 'Venmo'], ['CHECK', 'Check'], ['ZELLE', 'Zelle']];
  var SPLIT_FIELD = { CASH: 'splitCash', CHECK: 'splitCheck', VENMO: 'splitVenmo', ZELLE: 'splitZelle' };
  var SPLIT_WORDS = { CASH: 'cash', CHECK: 'check', VENMO: 'Venmo', ZELLE: 'Zelle' };
  function isSplitPay(s) { return !!(s && s.result && s.result.payMethod === 'SPLIT'); }
  function splitLinesOf(s) {
    var r = (s && s.result) || {};
    return SPLIT_WAYS.map(function (w) {
      var v = String(r[SPLIT_FIELD[w[0]]] || '').trim();
      return { method: w[0], cents: v === '' ? null : toCents(parseMoney(v)) };
    }).filter(function (l) { return l.cents !== null && l.cents > 0; });
  }
  function splitTipCents(s) {
    var t = String((s && s.result && s.result.tipAmount) || '').trim();
    return t === '' ? 0 : toCents(parseMoney(t));
  }
  function splitOf(s) { return Pricing.splitPayment(splitLinesOf(s), splitTipCents(s), stopDueCents(s)); }
  /* "$145 cash + $200 Venmo" — HSF's part of each way. */
  function splitWordsOf(s) {
    return splitOf(s).parts.map(function (p) { return '$' + money(fromCents(p.amount_cents)) + ' ' + SPLIT_WORDS[p.method]; }).join(' + ');
  }
  /* The one amount the rest of the app reads (the summary, the outbox, FINISH DAY) is HSF's total of the ways. */
  function splitSyncAmount(s) {
    if (!isSplitPay(s)) return;
    var sp = splitOf(s);
    s.result.amountCollected = sp.parts.length ? money(fromCents(sp.amount_cents)) : '';
  }
  function splitWhy(s) {
    var sp = splitOf(s), due = stopDueCents(s);
    if (sp.problem === 'NEEDS_TWO') return 'Type at least two ways they paid.';
    if (sp.problem === 'TIP_TOO_BIG') return 'The tip is more than they handed over.';
    if (sp.problem === 'DOES_NOT_ADD_UP') {
      return 'The ways add up to $' + money(fromCents(sp.total_cents)) + '. ' + rdFirst(s) + ' owes $' + money(fromCents(due)) +
        (sp.tip_cents ? ' + $' + money(fromCents(sp.tip_cents)) + ' tip = $' + money(fromCents(sp.expected_cents)) : '') + '.';
    }
    return sp.problem ? 'Check the amounts.' : '';
  }
  function splitSumHtml(s) {
    var sp = splitOf(s), due = stopDueCents(s);
    var lines = sp.parts.map(function (p) { return '$' + money(fromCents(p.gross_cents)) + ' ' + SPLIT_WORDS[p.method]; }).join(' + ');
    var head = (lines || 'Nothing typed yet') + (sp.parts.length ? ' = $' + money(fromCents(sp.total_cents)) : '');
    var want = 'Owes $' + money(fromCents(due)) + (sp.tip_cents ? ' + $' + money(fromCents(sp.tip_cents)) + ' tip = $' +
      money(fromCents(due + sp.tip_cents)) : '');
    var diff = sp.parts.length ? sp.total_cents - (due + sp.tip_cents) : null;
    var state = diff === null ? '' : diff === 0 ? 'It adds up.' : diff < 0 ? '$' + money(fromCents(-diff)) + ' short.'
      : '$' + money(fromCents(diff)) + ' over.';
    var cashPart = sp.parts.filter(function (p) { return p.method === 'CASH' || p.method === 'CHECK'; })
      .reduce(function (n, p) { return n + p.amount_cents; }, 0);
    return '<p class="rd-strong" data-split-sum="' + esc(diff === null ? '' : String(diff)) + '">' + esc(head) + '</p>' +
      '<p class="rd-sub">' + esc(want) + '</p>' +
      (state ? '<p class="' + (diff === 0 ? 'rd-sub' : 'rd-strong') + '" data-split-diff="' + esc(String(diff)) + '">' + esc(state) + '</p>' : '') +
      (diff === 0 ? '<p class="rd-sub" data-split-handin="' + esc(String(cashPart)) + '">' +
        (sp.tip_kept_cents ? 'Your $' + esc(money(fromCents(sp.tip_kept_cents))) + ' tip comes out of the cash. ' : '') +
        (cashPart ? 'You hand in $' + esc(money(fromCents(cashPart))) + (sp.parts.some(function (p) { return p.method === 'CHECK'; }) ? ' (cash and check)' : ' cash') + '. '
          : 'No cash to hand in. ') +
        (sp.tip_hsf_holds_cents ? 'HSF holds $' + esc(money(fromCents(sp.tip_hsf_holds_cents))) + ' of your tip and pays it to you.' : '') + '</p>' : '');
  }
  function rdSplitHtml(s) {
    var r = s.result;
    return '<div class="rd-box" data-split-pay="1">' +
      '<p class="rd-sub">Type what they gave you each way, tip included. Leave the others empty.</p>' +
      SPLIT_WAYS.map(function (w) {
        return field(w[1], textInput('stop.' + s.id + '.result.' + SPLIT_FIELD[w[0]], r[SPLIT_FIELD[w[0]]],
          { inputmode: 'decimal', placeholder: '$0' }));
      }).join('') +
      '<div data-tip-field="1">' + field('Your tip, said once (yours, never HSF money)', textInput('stop.' + s.id + '.result.tipAmount', r.tipAmount,
        { inputmode: 'decimal', placeholder: 'Optional' }), 'A cash tip stays in your hand.') + '</div>' +
      '<div id="rdSplitSum" data-split-sum-box="1">' + splitSumHtml(s) + '</div>' +
      (splitLinesOf(s).some(function (l) { return l.method === 'CASH' || l.method === 'CHECK'; })
        ? '<p class="rd-sub" data-envelope-line="SPLIT">The cash goes in the HSF payment envelope.</p>' : '') +
      (splitLinesOf(s).some(function (l) { return l.method === 'VENMO' || l.method === 'ZELLE'; })
        ? '<p class="rd-sub" data-never-guess="1">Make sure the Venmo or Zelle went to HSF. The owner checks it.</p>' : '') +
    '</div>';
  }
  /* THE CODE IS THE CUSTOMER'S SCREEN (owner walkthrough round 2, 2026-10-22). A Venmo or Zelle payment opens its code
     at once, full screen: the big QR, the amount, the handle, and one "Paid, continue" for the driver; no button to
     pick the method or to open the code, and no "Show the customer" wrapper. "Paying another way?" is the one small
     way out. Cash keeps "I have the $X". */
  function payCodeHtml(s) {
    var r = s.result;
    var zelle = r.payMethod === 'ZELLE';
    var img = zelle ? './assets/img/qr-zelle.png' : './assets/img/qr-venmo.png';
    /* ZELLE GOES TO THE EMAIL, NEVER THE PHONE (pay-wood-1, owner 2026-10-25). Customers sent Zelle to HSF's texting
       number, which Chase refuses as a Zelle ID (it is a VoIP line): the money sat pending and was cancelled after 14
       days. The QR is the bank's own code for highschool.firewood@gmail.com (decoded from HSF_Zelle_QR.jpeg), and under
       it the email itself, big, with a copy button, and the one warning. */
    var zelleTo = zelleRecipient();
    var handle = zelle
      ? 'Shows as <b>' + esc(ZELLE_BUSINESS_NAME) + '</b>'
      : 'To ' + (settings.venmoHandle ? esc(settings.venmoHandle) : 'High School Firewood') + ' ' + esc(VENMO_NAME_NOTE);
    return '<div class="paycode" role="dialog" aria-label="Payment code" data-pay-code="' + esc(r.payMethod) + '">' +
      '<div class="paycode-in">' +
        '<p class="paycode-title">Scan to pay with ' + (zelle ? 'Zelle' : 'Venmo') + '</p>' +
        '<img class="paycode-qr" src="' + img + '" alt="High School Firewood ' + (zelle ? 'Zelle' : 'Venmo') + ' QR code">' +
        '<p class="paycode-amt" data-pay-code-amount="1">$' + esc(money(fromCents(stopDueCents(s)))) + '</p>' +
        (rdBreakdownWords(s) ? '<p class="paycode-sub">' + esc(rdBreakdownWords(s)) + '</p>' : '') +
        (zelle
          ? '<p class="paycode-zelle" data-zelle-to="' + esc(zelleTo) + '">Send to <b class="paycode-email">' + esc(zelleTo) +
              '</b></p>' +
            '<button type="button" class="btn btn--ghost paycode-copy" data-act="copy-zelle">Copy the email</button>'
          : '') +
        '<p class="paycode-handle" data-pay-code-handle="1">' + handle + '</p>' +
        '<button type="button" class="btn btn--primary rd-main" data-act="pay-code-paid" data-id="' + esc(s.id) + '">Paid, continue</button>' +
        '<button type="button" class="btn rd-linkbtn" data-act="pay-method-change" data-id="' + esc(s.id) + '">Paying another way?</button>' +
      '</div></div>';
  }
  /* "CUSTOMER NOT HOME / WILL PAY LATER" (pay-later-1). One tap: the stop is delivered with the payment still owed
     (method UNPAID, pay_later), and the thank-you text asks how they would like to pay. */
  var PAY_LATER_LABEL = 'Customer not home / will pay later';
  function rdPayLaterHtml(s) {
    return '<div class="rd-paylater" data-pay-later="1">' +
      '<button type="button" class="btn btn--ghost rd-quiet rd-paylater-btn" data-act="pay-later" data-id="' + esc(s.id) + '">' +
        esc(PAY_LATER_LABEL) + '</button>' +
      '<p class="rd-sub">Delivered, not paid yet. It stays owed, and your text asks how they would like to pay.</p>' +
    '</div>';
  }
  /* TEXT THEM THE PAY LINK (pay-later-1, owner 2026-11-07: Bowman's customers want Venmo and are not home, and the code on
     his screen is no use to nobody). One text, opened in Messages to the customer's number: what they owe, Zelle and
     Venmo first (nobody is home to hand cash to), our official Zelle email, and the Venmo link alone on the last line.
     Only the official recipients, never a guess: the Venmo is OFFICIAL_VENMO_HANDLE (the same account as qr-venmo.png);
     should it ever be blank or not a username, the text is Zelle only. */
  function venmoHandleOk() {
    var h = String(settings.venmoHandle || '').trim().replace(/^https?:\/\/(www\.)?venmo\.com\/(u\/)?/i, '').replace(/^@/, '').replace(/\/+$/, '');
    return /^[A-Za-z0-9_-]{2,30}$/.test(h) ? h : null;
  }
  function payLinkMethods() { return venmoHandleOk() ? ['ZELLE', 'VENMO'] : ['ZELLE']; }
  function payLinkText(s) {
    var nm = SOP.greetName(s.title, s.name);
    var due = stopDueCents(s);
    var venmo = venmoHandleOk();
    var notHome = s.flow.present !== true;
    var lines = [
      'Hi' + (nm ? ' ' + nm : '') + ', this is ' + driverIntroName() + ' with High School Firewood. Your firewood is delivered.' +
        (s.flow.present === false ? ' Sorry we missed you!' : ''),
      (due > 0 ? 'Your total is ' + custDollars(due) + '. ' : '') + (venmo
        ? (notHome ? 'Since you weren\'t home, Zelle or Venmo is easiest.' : 'Zelle or Venmo is easiest.')
        : (notHome ? 'Since you weren\'t home, Zelle is easiest.' : 'Zelle is easiest.')),
      'Zelle: ' + zelleRecipient() + ' (it shows as High School Firewood LLC)'
    ];
    if (venmo) lines.push('Or pay with Venmo here ' + VENMO_NAME_NOTE + ':', 'https://venmo.com/u/' + venmo);
    return lines.join('\n\n');
  }
  function rdPayLinkHtml(s) {
    var f = s.flow;
    var text = f.payLinkText === null || f.payLinkText === undefined ? payLinkText(s) : f.payLinkText;
    return '<div class="rd-box rd-paylink" data-pay-link="1">' +
      '<p class="rd-strong">Text ' + esc(rdFirst(s)) + ' the pay link</p>' +
      textArea('stop.' + s.id + '.flow.payLinkText', text, { rows: 7 }) +
      rdQuiet('Text them the pay link', 'rd-pay-link-text', { id: s.id }) +
      rdTick('payLinkSent', f.payLinkSentAt ? 'I sent the pay link (' + fmtClock(f.payLinkSentAt) + ')' : 'I sent the pay link',
        !!f.payLinkSentAt, 'rd-pay-link-sent', { id: s.id }, { standout: true }) +
    '</div>';
  }
  /* "IS THE EXTRA A TIP FOR YOU?" (driver-close-1, 11 PAYMENT_MISMATCH cards 11/6-11/14: Milo "Collected 120.00 vs due
     109.00"). The driver types the whole handful of cash into the amount; the tip box was folded away, so 7 tips were
     never his on the record and 4 were counted twice (in the amount AND the tip box). Asked once per amount, on Next,
     for CASH only: cash over the amount is in his hand, while extra Venmo, Zelle or check money went to HSF and the
     owner sorts it (tip-truth.mjs). YES moves exactly the difference into the tip and the amount becomes what is owed,
     so the tip is never in both. */
  function tipAskApplies(s) {
    var r = s && s.result;
    if (!r || r.payMethod !== 'CASH') return false;
    var col = toCents(parseMoney(r.amountCollected)), due = stopDueCents(s);
    return !!due && col > due;
  }
  function tipAskNow(s) {
    return tipAskApplies(s) && s.flow.tipAskedFor !== toCents(parseMoney(s.result.amountCollected));
  }
  function rdTipAskPage(s) {
    var r = s.result, first = rdFirst(s);
    var col = toCents(parseMoney(r.amountCollected)), due = stopDueCents(s), extra = col - due;
    var typed = String(r.tipAmount || '').trim() === '' ? 0 : toCents(parseMoney(r.tipAmount));
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<div class="rd-box rd-tip-ask" data-tip-ask="' + esc(money(fromCents(extra))) + '">' +
          '<p class="rd-sub">You have $' + esc(money(fromCents(col))) + '. ' + esc(first) + ' owes $' + esc(money(fromCents(due))) + '.</p>' +
          '<h1 class="rd-h1">Is the extra $' + esc(money(fromCents(extra))) + ' a tip for you?</h1>' +
          (typed && typed !== extra ? '<p class="rd-sub" data-tip-replaces="1">You also typed a $' + esc(money(fromCents(typed))) +
            ' tip. Yes makes your tip $' + esc(money(fromCents(extra))) + '.</p>' : '') +
          '<p class="rd-sub">Yes: you hand in $' + esc(money(fromCents(due))) + ' and keep $' + esc(money(fromCents(extra))) +
            '. No: it all goes to HSF and the owner checks it.</p>' +
        '</div>'
      ]),
      actionbar: rdStepBar(rdTextBtn('No', 'tip-extra-no', { id: s.id }), rdMain('Yes, it’s my tip', 'tip-extra-yes', { id: s.id }))
    };
  }

  function rdPaymentPage(s) {
    var r = s.result;
    var f0 = s.flow;
    /* driver-close-1: the one tip question, when Next found more cash than is owed. */
    if (f0.tipAsk && tipAskNow(s)) return rdTipAskPage(s);
    /* The customer said Venmo or Zelle on the order: that method is already picked, and its code is up. */
    var known = String(s.payMethodKnown || '').toUpperCase();
    if (!r.payMethod && !f0.payAutoSkip && (known === 'VENMO' || (known === 'ZELLE' && zelleRecipient()))) {
      r.payMethod = known;
      saveShift();
    }
    var due = fromCents(stopDueCents(s));
    var first = rdFirst(s);
    var g = stepGate(s);
    var codeUp = (r.payMethod === 'VENMO' || (r.payMethod === 'ZELLE' && zelleRecipient())) && !f0.payCodeDone;
    var chosen = RD_PAY.filter(function (p) { return p[0] === r.payMethod; })[0];
    /* split-pay-1: two ways is its own one line. */
    if (r.payMethod === 'SPLIT') chosen = ['SPLIT', 'Two ways (split)', 'Paid two ways'];
    /* pay-later-1: the not-home answer names itself, on the one line and on the button. */
    if (chosen && isPayLater(s)) chosen = ['UNPAID', 'Not home, will pay later', 'Will pay later'];
    var extra = '';
    /* THE NAME ON AN ELECTRONIC PAYMENT (driver-parity-1, the old payer-name field): it goes into the COMPLETE update
       and is how the owner finds the payment in Venmo or Chase. */
    var payerField = field('Name on the ' + (r.payMethod === 'VENMO' ? 'Venmo' : 'Zelle') + ' payment',
      textInput('stop.' + s.id + '.result.payerName', r.payerName, { placeholder: 'The name it shows' }));
    if (r.payMethod === 'VENMO') {
      extra = '<p class="rd-sub" data-never-guess="1">Make sure they used this exact HSF Venmo. Never guess recipient information.</p>' + payerField +
        rdTextBtn('Show the code again', 'pay-code-again', { id: s.id });
    } else if (r.payMethod === 'ZELLE') {
      extra = zelleRecipient()
        ? '<p class="rd-sub" data-zelle-email-line="1">Zelle goes to <b>' + esc(zelleRecipient()) + '</b>, never our phone number.</p>' +
          rdTick('zelleNameConfirmed', first + ' saw it go to ' + ZELLE_BUSINESS_NAME, !!r.zelleNameConfirmed,
            'zelle-confirm', { id: s.id }) + payerField + rdTextBtn('Show the code again', 'pay-code-again', { id: s.id }) +
          '<p class="rd-sub" data-never-guess="1">If you cannot confidently confirm the payment went through, pick Didn’t pay instead. The owner checks it.</p>'
        : '<p class="rd-sub">Zelle is not set up on this phone. Pick another way, or Didn’t pay.</p>';
    } else if (r.payMethod === 'CASH') {
      extra = '<p class="rd-sub" data-envelope-line="CASH">Do not count the cash in front of them. It goes in the HSF payment envelope.</p>';
    } else if (r.payMethod === 'CHECK') {
      extra = '<p class="rd-sub" data-envelope-line="CHECK">Made out to High School Firewood. It goes in the HSF payment envelope.</p>';
    } else if (r.payMethod === 'SPLIT') {
      extra = rdSplitHtml(s);
    } else if (r.payMethod === 'UNPAID' && isPayLater(s)) {
      /* pay-later-1: the pay link, one tap, then on. It stays owed until HSF sees the money. */
      extra = rdPayLinkHtml(s) +
        '<p class="rd-sub" data-pay-later-note="1">It stays owed until HSF sees the money. You can still send our Zelle or Venmo code after you pull away.</p>';
    } else if (r.payMethod === 'UNPAID') {
      /* The old UNPAID note: the honest answer, and the follow-up is not his. */
      extra = '<p class="rd-sub" data-unpaid-note="1">That is the honest answer when payment is not clearly completed. The owner follows up.</p>';
    }
    /* More than what is owed: electronic money is in an HSF account (the owner reviews it); cash over the amount is a
       tip only if the driver keeps it apart (the old warning). */
    var colC = toCents(parseMoney(r.amountCollected));
    var dueCx = stopDueCents(s);
    if (r.payMethod && r.payMethod !== 'UNPAID' && r.payMethod !== 'SPLIT' && dueCx && colC > dueCx) {
      extra += (r.payMethod === 'VENMO' || r.payMethod === 'ZELLE')
        ? '<p class="rd-sub" data-overpay="1">That is more than the $' + esc(money(fromCents(dueCx))) + ' owed. It went to HSF, so the owner reviews it. It is not a tip you already have.</p>'
        : '<p class="rd-sub" data-overpay="1">That is more than the $' + esc(money(fromCents(dueCx))) + ' owed. A tip goes in the tip field, not here.</p>';
    }
    var label = !r.payMethod ? 'Next' : chosen[2];
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<p class="rd-sub">' + esc(first) + ' owes</p>',
        '<p class="rd-money" data-owes="' + esc(money(due)) + '">$' + esc(money(due)) + '</p>',
        rdWoodRateHtml(s),
        rdAgreedLineHtml(s),
        rdFeeSplit(s).fee ? '<p class="rd-sub" data-fee-line="1">$' + esc(money(fromCents(rdFeeSplit(s).wood))) + ' for the wood + $' +
          esc(money(fromCents(rdFeeSplit(s).fee))) + ' delivery fee (they agreed to it)</p>' : '',
        /* extra-work-hourly-1: the timed extra work, with the time, so the customer sees where the figure comes from. */
        rdFeeSplit(s).extra ? '<p class="rd-sub" data-extra-line="' + esc(rdFeeSplit(s).extra) + '">+ $' +
          esc(money(fromCents(rdFeeSplit(s).extra))) + ' extra work: ' + esc(extraWorkWords(s)) + '</p>' : '',
        s.service === 'DUMPED' ? '<p class="rd-sub" data-dumped="1">' + (s.atDoorDump
          ? 'Dumped at the door: they ordered stacking, so there is no 2.5% discount.'
          : 'Dumped: the 2.5% discount is already in this amount.') + '</p>' : '',
        /* ONCE PICKED, THE ANSWER IS ONE LINE (driver-walkthrough-fixes-1: the code, the Zelle tick, the payer and the
           amount were all below five big choices, off the screen). "Change" brings the five back. */
        chosen
          ? '<div class="rd-list" data-pay-chosen="' + esc(chosen[0]) + '">' +
              rdRow('Paid: <b>' + esc(chosen[1]) + '</b>', 'pay-method-change', { id: s.id }, 'Change') + '</div>'
          /* NOBODY HOME, NOBODY TO PAY (pay-later-1, owner 2026-11-07): on the not-home path the one answer that fits
             leads, big; the five stay under it for a customer who paid anyway. At the door it is the last choice. */
          : (f0.present === false ? rdPayLaterHtml(s) : '') +
            '<p class="rd-strong" style="margin-top:14px">' + (f0.present === false ? 'Or, if ' + esc(first) + ' paid:' : 'How did ' + esc(first) + ' pay?') + '</p>' +
            /* WE PREFER CASH (cash-first-1, owner 2026-10-27): he asks for cash first; Venmo or Zelle only without it. */
            '<p class="rd-sub" data-cash-first="1">Ask for cash first. Venmo or Zelle only if they have no cash.</p>' +
            '<div class="rd-choices">' + RD_PAY.map(function (p) {
              return rdChoice(p[1], 'pay-method', r.payMethod === p[0], { id: s.id, v: p[0] });
            }).join('') + '</div>' +
            /* split-pay-1: paid two ways, under the five, never the default. */
            '<div data-split-offer="1">' + rdQuiet('Paid two ways? (cash + Venmo…)', 'pay-split', { id: s.id }) + '</div>' +
            (f0.present === false ? '' : rdPayLaterHtml(s)),
        extra,
        /* THE AMOUNT RECEIVED IS ASKED AGAIN, IN SIGHT (driver-fixes-2; the old payment screen's field). Folded away in
           4.23 it was never filled: Bollingham's CASH reached the books with no amount. Still only what he actually saw,
           and one tap when it is exactly what is owed. */
        /* The one tap first, in sight (driver-walkthrough-fixes-1: for cash it is now required). */
        codeUp ? payCodeHtml(s) : '',
        r.payMethod && r.payMethod !== 'UNPAID' && r.payMethod !== 'SPLIT'
          ? (String(r.amountCollected || '').trim() === '' && stopDueCents(s) > 0
              ? '<div data-pay-exact="1">' + rdQuiet({ CASH: 'I have the $' + money(due), CHECK: 'The check is for $' + money(due) }[r.payMethod] ||
                  ('I saw $' + money(due) + ' go through'), 'rd-pay-exact', { id: s.id }) +
                  /* THE WHOLE AMOUNT, SAID (owner 2026-10-22, Mr. Bollingham): the frozen customer total is the product plus an
                     accepted long-distance fee, and the line under the one tap says so. */
                  rdBreakdownHtml(s) + '</div>' : '') +
            field(r.payMethod === 'CASH' ? 'Or the cash you actually have' : 'Amount you actually saw',
              textInput('stop.' + s.id + '.result.amountCollected', r.amountCollected,
                { inputmode: 'decimal', placeholder: 'Due: $' + money(due) })) +
            /* THE TIP BOX IS IN SIGHT (driver-close-1): folded under "A tip?" it was never found, and the tip went into
               the amount instead. */
            '<div data-tip-field="1">' +
              field('Your tip (yours, never HSF money)', textInput('stop.' + s.id + '.result.tipAmount', r.tipAmount,
                { inputmode: 'decimal', placeholder: 'Optional' }),
                r.payMethod === 'CASH' ? 'Extra cash they gave you to keep.' : '') +
            '</div>'
          : ''
      ]),
      actionbar: rdMain(esc(label), rdNextAct(s), { id: s.id }, !g.ok, g.why)
    };
  }

  /* D12. THE REVIEW, LAST TRIP ONLY. The ask is the SOP's own sentence (sop-data.js reviewRequest); the code
     opens full screen. "I asked" and "Not a good moment" are both recorded, with no typing. Somebody who has
     already reviewed is thanked, never asked again (the same person rule as before). */
  function rdReviewPage(s) {
    var first = rdFirst(s);
    var r = s.result;
    /* THE REFERRAL ASK, AT THE DOOR: ONLY THE ANSWER (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: the
       referral text opened Messages at the door, one screen before "pull away before you touch the phone"). Asked
       right after a review, in the review step, so the step count never changes. Yes or No, and who they named if
       they did; the text itself is offered after pulling away, with the thank-you text. */
    /* A REFERRAL WITHOUT A REVIEW (referral-any-1, owner 2026-10-31: "did you ask for a review or a referral?"). He tapped
       "I asked for a referral" on a review page: what they said, the same Yes or No and the same record, then back to
       the review answer (or on, when that is answered too). */
    if (rdReferralAskedNow(s) && !rdCustomerReviewed(s)) {
      return {
        html: rdPage('', [
          stepLabelHtml(s),
          '<h1 class="rd-h1">Did ' + esc(first) + ' say yes to referring friends?</h1>',
          '<p class="rd-label">You asked something like</p>',
          '<div class="rd-say" data-say="referral">“' + esc(SOP.MESSAGES.referralAsk) + '”</div>',
          rdReferralCaptureHtml(s),
          '<p class="rd-sub" data-referral-any="1">If yes, your thank-you text after you pull away carries our info to share.</p>',
          rdQuiet('I didn’t ask for a referral', 'rd-referral-asked', { id: s.id, v: 'off' })
        ]),
        actionbar: rdStepBar(rdTextBtn('No', 'rd-referral', { id: s.id, v: 'no' }),
          rdMain('Yes', 'rd-referral', { id: s.id, v: 'yes' }))
      };
    }
    if (rdReferralAskNow(s)) {
      return {
        html: rdPage('', [
          stepLabelHtml(s),
          '<h1 class="rd-h1">Ask ' + esc(first) + ' to refer friends</h1>',
          '<p class="rd-label">Say this</p>',
          /* THEY ALREADY REVIEWED (driver-flow-next-1, owner 2026-10-25): the owner's question, always asked. */
          '<div class="rd-say" data-say="referral">“' + esc(r.reviewOutcome === 'ALREADY REVIEWED' && SOP.MESSAGES.referralAskReviewed
            ? SOP.MESSAGES.referralAskReviewed : SOP.MESSAGES.referralAsk) + '”</div>',
          rdReferralCaptureHtml(s),
          '<p class="rd-sub">' + (r.reviewOutcome === 'ALREADY REVIEWED'
            ? 'Either way, your thank-you text after you pull away gives them our info to share.'
            : 'If yes, you text them our contact information after you pull away.') + '</p>'
        ]),
        actionbar: rdStepBar(rdTextBtn('No', 'rd-referral', { id: s.id, v: 'no' }),
          rdMain('Yes', 'rd-referral', { id: s.id, v: 'yes' }))
      };
    }
    var onFile = String(s.reviewOnFile || '').trim();
    /* review-ref-1: HSF knows (the order, a mark, a matched review, or their name on a Google review), unless the
       customer told the driver they never left one. */
    var already = rdKnownReviewed(s);
    var ask = s.flow.present === false ? SOP.MESSAGES.reviewRequestVideo : SOP.MESSAGES.reviewRequest;
    /* AFTER "I ASKED", WHAT HAPPENED (driver-parity-1, the old rule): a customer who wants the link texted gets it
       in the thank-you text on the last page; skipping this question used to drop that link. */
    if (r.reviewOutcome === 'ASKED') {
      return {
        html: rdPage('', [
          stepLabelHtml(s),
          '<h1 class="rd-h1">What happened when you asked?</h1>',
          '<div class="rd-choices" data-review-detail="1">' +
            rdChoice('They scanned the code', 'review-agreed', r.reviewDetail === 'SCANNED', { id: s.id, v: 'scanned' }) +
            rdChoice('They want the link texted', 'review-agreed', r.reviewDetail === 'NEEDS_LINK', { id: s.id, v: 'link' }) +
            rdChoice('They didn’t say yes', 'review-agreed', r.reviewDetail === 'NO_COMMIT', { id: s.id, v: 'no' }) +
          '</div>',
          '<p class="rd-sub">They want it texted: the link goes into your thank-you text.</p>',
          rdReferralOfferHtml(s),
          rdQuiet('Show the review code', 'qt-qrshow', { id: s.id, v: 'review' })
        ]),
        actionbar: rdStepBar(rdTextBtn('I didn’t ask after all', 'rd-review', { id: s.id, v: 'not' }),
          rdMain('Next', 'step-next', { id: s.id }, !r.reviewDetail, 'Pick what happened when you asked.'))
      };
    }
    /* NOT ASKED NEEDS A REASON (the old rule), and the owner reads it: already reviewed, or something is not right
       yet and HSF asks later once it is put right. */
    if (r.reviewOutcome === 'NOT ASKED') {
      var why = String(r.issue || '').trim();
      return {
        html: rdPage('', [
          stepLabelHtml(s),
          '<h1 class="rd-h1">Why didn’t you ask?</h1>',
          '<p class="rd-sub">Something not right yet, or they already reviewed? Say so. The owner reads this.</p>',
          rdQuiet('They said they already left a review', 'rd-review', { id: s.id, v: 'said' }),
          /* ONE TAP FOR THE USUAL REASONS (live-dispatch-1 friction pass): typing on a phone in a driveway was the slow way
             past this page. The words still go to the owner; he can add to them. */
          '<div class="rd-two" data-review-why="1">' + ['They were in a hurry', 'Something was not right yet', 'The office will ask them']
            .map(function (w) { return rdQuiet(w, 'rd-review-why', { id: s.id, v: w }); }).join('') + '</div>',
          textArea('stop.' + s.id + '.result.issue', r.issue, { rows: 3, placeholder: 'A short, true reason' }),
          rdReferralOfferHtml(s)
        ]),
        actionbar: rdStepBar(rdTextBtn('I asked after all', 'rd-review', { id: s.id, v: 'asked' }),
          rdMain('Next', 'step-next', { id: s.id }, !why, 'Type why you didn’t ask.'))
      };
    }
    /* THEY ALREADY LEFT US A REVIEW: A REFERRAL INSTEAD (review-ref-1, owner Bray 2026-11-13: "just ask for a referral
       instead of a review ... they say yes, but don't realize they already left one"). One screen: thank them for the
       review and ask for a referral, in the owner's words, with who they named. Yes or No records both answers (the
       review as ALREADY REVIEWED / ON_FILE, the referral the usual REFERRAL_ASK note) and moves on. Google allows one
       review per person, so asking again only confuses them. */
    if (already) {
      var who = onFile ? (firstNameOf(onFile) || onFile) : first;
      return {
        html: rdPage('', [
          stepLabelHtml(s),
          '<h1 class="rd-h1">Ask ' + esc(who) + ' for a referral</h1>',
          '<p class="rd-label" data-prior-review="' + esc((s.priorReview && s.priorReview.source) || (onFile ? 'ON_FILE' : 'ORDER')) + '">' +
            esc(SOP.MESSAGES.priorReviewLead) + '</p>',
          '<div class="rd-say" data-say="referral-reviewed">“' + esc(SOP.MESSAGES.referralAskReviewed) + '”</div>',
          rdReferralCaptureHtml(s),
          '<p class="rd-sub">Do not ask for another review. Your thank-you text after you pull away gives them our info to share.</p>',
          /* The way out of a wrong match: the ordinary review ask comes back, and HSF is told. */
          rdQuiet('They say they never left a review', 'rd-prior-review-wrong', { id: s.id })
        ]),
        actionbar: rdStepBar(rdTextBtn('No one', 'rd-reviewed-referral', { id: s.id, v: 'no' }),
          rdMain('They named someone', 'rd-reviewed-referral', { id: s.id, v: 'yes' }))
      };
    }
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Ask for a review</h1>',
        '<p class="rd-label">Say something like this</p>',
        '<div class="rd-say" data-say="review">“' + esc(ask) + '”</div>',
        /* "I ALREADY DID" (driver-flow-next-1, owner 2026-10-25): recorded as ALREADY REVIEWED, then the referral
           question (always), and the thank-you text after pulling away thanks them and gives our info to share. */
        rdQuiet('They said they already left a review', 'rd-review', { id: s.id, v: 'said' }),
        /* "DID YOU ASK FOR A REVIEW OR A REFERRAL?" (referral-any-1): the review answer is the bar below; a referral,
           instead or as well, is this one quiet button. */
        rdReferralOfferHtml(s),
        /* THE SAME NEUTRAL RULE FOR EVERYBODY (OS1, owner correction): asking only the customers who seemed happy
           is review gating, which Google prohibits. */
        /* The old review step's rule (OS1, owner correction), in its own words: who not to ask, and everyone else the
           same way. */
        '<p class="rd-sub" data-review-rule="1">If they already reviewed, do not ask. If something went wrong that is not fixed yet, ' +
          'do not ask: tell the owner so it gets put right, and HSF asks later. Otherwise, ask everyone the same way. ' +
          'Never ask for stars or for them to mention you.</p>',
        '<details class="help"><summary>The code will not scan?</summary><div class="help-body">' +
          'Keep the full code on screen and try again, about 8 to 12 inches away. Turn the brightness up and step out of glare. ' +
          'A dirty camera lens is the most common cause. Still stuck? Tap I asked, then "They want the link texted": the link ' +
          'goes into the thank-you text. Google may ask them to sign in; never troubleshoot their passwords or accounts.</div></details>',
        rdQuiet('Show the review code', 'qt-qrshow', { id: s.id, v: 'review' })
      ]),
      actionbar: rdStepBar(rdTextBtn('I didn’t ask', 'rd-review', { id: s.id, v: 'not' }),
        rdMain('I asked', 'rd-review', { id: s.id, v: 'asked' }))
    };
  }

  /* REFERRALS (owner 2026-10-20: "Would you be willing to refer us to your friends? If so, we can send you our contact
     information."). The question is the last part of the review step (rdReviewPage); HSF's contact information to share
     (nothing about the driver, no discount) is offered on the last page, after pulling away, with the thank-you text.
     Nobody home with a review on file: the note goes by text, no question. Both answers, and the text being sent, are
     recorded on the stop (NOTE events, REFERRAL_ASK). */
  /* A CUSTOMER WHO ALREADY REVIEWED, AT THE DOOR (driver-flow-next-1): the thank-you text thanks them for the review
     and gives HSF's information to share (SOP.MESSAGES.reviewedThankYou). */
  function rdReviewedThanks(s) {
    return !!(s && s.result && s.result.reviewOutcome === 'ALREADY REVIEWED' && s.flow.present !== false && !laterTripFollows(s));
  }
  function rdReferralAskNow(s) {
    var f = s.flow;
    return (f.present !== false && !f.referralAnswer && rdReferralApplies(s) && rdReviewAnswered(s)) || rdReferralAskedNow(s);
  }
  /* A REFERRAL ASKED WITHOUT A REVIEW (referral-any-1, owner 2026-10-31: Ansel was told not to ask for a review, asked
     for a referral, they said yes, and nothing could record it or put it in the text). Only an option, never a prompt:
     the 10/22 rule stands that the referral QUESTION is shown to a customer who reviewed. "I asked for a referral" on
     any review page opens what they said; the answer is the same REFERRAL_ASK note the reviewer's is. */
  function rdReferralAskedNow(s) {
    var f = s.flow;
    return !!f.referralAsked && !f.referralAnswer && f.present !== false && !laterTripFollows(s);
  }
  /* WHO THEY NAMED (review-ref-1): the friend's name, and the number when they give it. A name with a 10-digit number
     becomes a referral lead on Lyle's list, tied to this customer and to the driver who asked (referral-followup.mjs). */
  function rdReferralCaptureHtml(s) {
    return field('Did they name anyone? (optional)', textInput('stop.' + s.id + '.flow.referralWho', s.flow.referralWho,
        { placeholder: 'Names they mentioned' })) +
      field('Their phone number (optional)', textInput('stop.' + s.id + '.flow.referralPhone', s.flow.referralPhone,
        { placeholder: 'If they gave one', inputmode: 'tel', type: 'tel' }));
  }
  function rdReferralPhone(s) {
    var d = String((s && s.flow && s.flow.referralPhone) || '').replace(/\D/g, '');
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    return d.length === 10 ? d : null;
  }
  /* HSF ALREADY KNOWS THEY REVIEWED (review-ref-1): the order says ALREADY, a reviewer is on file, or the server sent
     prior_review (a HIGH answer only). The customer saying they never did wins, for this stop. */
  function rdKnownReviewed(s) {
    if (!s || (s.flow && s.flow.priorReviewWrong)) return false;
    return s.reviewStatus === 'ALREADY' || !!String(s.reviewOnFile || '').trim() || !!s.priorReview;
  }
  /* THE REVIEW LINE BY THE CUSTOMER'S NAME (review-status-1, owner Bray 2026-11-23: "Design the app so drivers know in
     the app if people have left a review"). One short line, never a button:
       REVIEWED  HSF knows (rdKnownReviewed), or they told him so at this door: "Already left us a Google review ✓ (Oct 12)"
                 and "Ask for a referral instead." The review step already does that (review-ref-1); this changes nothing in it.
       NOT_YET   the server is sure enough nothing matches them (prior-review.mjs reviewKnownForDriver): "No review yet".
                 Information only: the review ask is the same neutral ask for everyone who has not reviewed (Google
                 forbids review gating), so nothing else on the stop changes.
       nothing   HSF cannot say (a weak name match, a quiet review feed, an older server), or the customer said the
                 match was wrong. */
  function rdReviewKnown(s) {
    if (!s) return null;
    if (rdKnownReviewed(s) || (s.result && s.result.reviewOutcome === 'ALREADY REVIEWED')) return 'REVIEWED';
    if (s.flow && s.flow.priorReviewWrong) return null;
    return s.reviewKnown === 'NOT_YET' ? 'NOT_YET' : null;
  }
  var RD_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /* "Oct 12", or "Oct 12, 2025" when it is not this year. */
  function rdReviewDayWords(day) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return '';
    return RD_MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) + (Number(m[1]) !== new Date().getFullYear() ? ', ' + m[1] : '');
  }
  function rdReviewLineHtml(s) {
    var k = rdReviewKnown(s);
    if (k === 'REVIEWED') {
      var day = rdReviewDayWords(s.priorReview && s.priorReview.reviewDate);
      return '<p class="rd-review-line rd-review-line--done" data-review-known="REVIEWED">Already left us a Google review ' +
        '<span aria-hidden="true">\u2713</span>' + (day ? ' <span class="rd-review-day">(' + esc(day) + ')</span>' : '') +
        '<span class="rd-review-hint">Ask for a referral instead.</span></p>';
    }
    if (k === 'NOT_YET') return '<p class="rd-review-line" data-review-known="NOT_YET">No review yet</p>';
    return '';
  }
  function rdReferralOfferable(s) {
    var f = s.flow;
    return f.present !== false && !laterTripFollows(s) && !rdCustomerReviewed(s);
  }
  function rdReferralOfferHtml(s) {
    if (!rdReferralOfferable(s)) return '';
    var f = s.flow;
    if (f.referralAnswer) {
      return '<p class="rd-sub" data-referral-recorded="' + esc(f.referralAnswer) + '">Referral: ' + esc(rdFirst(s)) +
        (f.referralAnswer === 'NO' ? ' said no.' : ' said yes. Our info goes in your thank-you text.') + '</p>';
    }
    return rdQuiet('I asked for a referral', 'rd-referral-asked', { id: s.id, v: 'on' });
  }
  /* OUR INFO IN THE THANK-YOU (referral-any-1): offered on the last page wherever no other text already carries it (the
     reviewed thank-you has it; a reviewer's yes has its own referral text, unchanged). On when they said yes at the door;
     off otherwise; never offered after a no. Ticking it with no answer recorded IS the answer: they said yes. */
  function rdReferralIncludeOffered(s) {
    var f = s.flow;
    return f.present !== false && !laterTripFollows(s) && !rdReviewedThanks(s) && !rdReferralTextDue(s) &&
      f.referralAnswer !== 'NO';
  }
  function rdReferralIncluded(s) {
    var f = s.flow;
    if (!rdReferralIncludeOffered(s)) return false;
    return f.referralInclude === true || (f.referralInclude !== false && (f.referralAnswer === 'YES' || f.referralAnswer === 'SENT'));
  }
  function rdReviewAnswered(s) {
    var rr = s.result;
    return !!rr.reviewOutcome &&
      !(rr.reviewOutcome === 'NOT ASKED' && !String(rr.issue || '').trim()) &&
      !(rr.reviewOutcome === 'ASKED' && !rr.reviewDetail);
  }
  /* The contact note goes on the last page, with the thank-you, after pulling away: he said yes at the door and the
     customer reviewed; or nobody was home and a review is on file (owner 2026-10-20: the note by text, no question). */
  function rdReferralTextDue(s) {
    var f = s.flow;
    if (!rdCustomerReviewed(s)) return false;
    /* They already reviewed: the thank-you text itself carries our info to share (driver-flow-next-1), one text. */
    if (rdReviewedThanks(s)) return false;
    if (f.present === false) return !laterTripFollows(s) && f.referralAnswer !== 'NO';
    return f.referralAnswer === 'YES' || f.referralAnswer === 'SENT';
  }
  function rdReferralTextHtml(s) {
    var f = s.flow;
    var first = rdFirst(s);
    if (!rdReferralTextDue(s)) return '';
    var text = f.referralText === null || f.referralText === undefined
      ? SOP.MESSAGES.referralNote({ title: s.title, name: s.name })
      : f.referralText;
    var sent = f.referralAnswer === 'SENT';
    return '<div class="rd-referral-text" data-referral-text="1">' +
      '<p class="rd-strong" style="margin-top:18px">' + (f.present === false
        ? esc(first) + ' already reviewed HSF. Text our contact information to share with friends.'
        : esc(first) + ' said yes to referring friends. Text our contact information.') + '</p>' +
      textArea('stop.' + s.id + '.flow.referralText', text, { rows: 7 }) +
      (sent ? '<p class="rd-sub" data-referral-sent="1">Sent.</p>'
        : '<div class="rd-two">' + rdQuiet('Text ' + esc(first) + ' our information', 'rd-referral-text', { id: s.id }) +
            rdQuiet('Copy it', 'rd-referral-copy', { id: s.id }) + '</div>' +
          rdTick('referralSent', 'I sent our information', false, 'rd-referral', { id: s.id, v: 'sent' }) +
          (f.present === false ? rdTextBtn('Not this time', 'rd-referral', { id: s.id, v: 'no' }) : '')) +
    '</div>';
  }

  /* THE REVIEW LINK, ITS OWN TEXT, RIGHT UNDER THE THANK-YOU (pay-later-1, owner 2026-11-07: "It was probably more
     important to get the review"). Only on a stop whose thank-you ends with the payment ask: the link cannot be last in
     that text, so it goes alone, first thing after it, standing out. Asked the same neutral way as everyone (no gating). */
  function rdReviewLinkTextHtml(s) {
    var f = s.flow;
    var base = composeReviewLinkText(s);
    if (!base) return '';
    var text = f.reviewLinkText === null || f.reviewLinkText === undefined ? base : f.reviewLinkText;
    return '<div class="rd-box rd-reviewlink" data-review-link-text="1">' +
      '<p class="rd-strong">Next, the review link. It matters most.</p>' +
      textArea('stop.' + s.id + '.flow.reviewLinkText', text, { rows: 4 }) +
      '<div class="rd-two">' + rdQuiet('Text the review link', 'rd-review-link-text', { id: s.id }) +
        rdQuiet('Copy it', 'rd-review-link-copy', { id: s.id }) + '</div>' +
      rdTick('reviewLinkSent', 'I sent the review link', !!f.reviewLinkSent, 'rd-review-link-sent', { id: s.id }, { standout: true }) +
    '</div>';
  }
  /* THE PAYMENT CODES, ONE TAP TO SEND (pay-later-1): the same Zelle and Venmo codes the payment page shows, shared as an
     image into his texting app with one line of words. Where the phone cannot share a picture, the code opens full screen
     to screenshot. Also on Help, for an answer that comes after he has driven on. */
  var payQrFiles = {};
  var PAY_QR_SRC = { zelle: './assets/img/qr-zelle.png', venmo: './assets/img/qr-venmo.png' };
  function payQrPreload() {
    if (!(window.fetch && window.File)) return;
    Object.keys(PAY_QR_SRC).forEach(function (k) {
      if (payQrFiles[k] !== undefined) return;
      payQrFiles[k] = null;
      try {
        fetch(PAY_QR_SRC[k]).then(function (res) { return res.ok ? res.blob() : null; }).then(function (b) {
          if (b) payQrFiles[k] = new File([b], 'high-school-firewood-' + k + '.png', { type: 'image/png' });
        }).catch(function () { delete payQrFiles[k]; });
      } catch (e) { delete payQrFiles[k]; }
    });
  }
  function payQrWords(s, k) {
    var due = s && paymentDue(s) ? stopDueCents(s) : 0;
    var total = due > 0 ? ' Your total is ' + custDollars(due) + '.' : '';
    if (k === 'zelle') return 'Here is our Zelle code. It goes to ' + zelleRecipient() + ' and shows as High School Firewood LLC.' + total + ' Thank you!';
    return 'Here is our Venmo code' + (settings.venmoHandle ? ', ' + settings.venmoHandle : '') + ' ' + VENMO_NAME_NOTE + '.' + total + ' Thank you!';
  }
  /* The customer the codes are most likely for: the latest stop of this route left owing at the door. */
  function lastUnpaidStop() {
    var list = (shift && shift.stops) || [];
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].status === 'COMPLETE' && payAskDue(list[i])) return list[i];
    }
    return null;
  }
  function rdPayCodesHtml(s) {
    return '<div class="rd-paycodes" data-pay-codes="1">' +
      '<p class="rd-strong" style="margin-top:18px">When ' + esc(rdFirst(s)) + ' answers, send that code</p>' +
      '<div class="rd-two">' +
        (zelleRecipient() ? rdQuiet('Send the Zelle code', 'rd-pay-qr', { id: s.id, v: 'zelle' }) : '') +
        rdQuiet('Send the Venmo code', 'rd-pay-qr', { id: s.id, v: 'venmo' }) +
      '</div>' +
      '<p class="rd-sub">Cash first: if they say cash, tell the owner when and where.</p>' +
    '</div>';
  }

  /* THE LAST PAGE: PULL AWAY, THANK THEM, FINISH (driver-parity-1). The old Pull away, thank-you and COMPLETE steps
     on one page, one thing at a time: pull away and park out of their view before the phone comes out; then the
     thank-you text (with the review link when they asked for it, or by default when nobody was home) and anything
     the owner should know; FINISH THE STOP writes COMPLETE and the COMPLETE update for the owner. */
  function rdCompletePage(s) {
    var f = s.flow;
    var r = s.result;
    var first = rdFirst(s);
    if (s.status !== 'PENDING' || s.reopened) return renderStepComplete(s);
    if (!f.pulledAway) {
      return {
        html: rdPage('', [
          stepLabelHtml(s),
          /* The old PULL AWAY FIRST step's own words (6de094f4 renderStepPullaway). */
          '<h1 class="rd-h1">Pull away first</h1>',
          '<div class="rd-say" data-say="pullaway">Pull a few houses away and park safely, out of the customer’s direct view, before you touch the phone.</div>'
        ]),
        actionbar: rdMain('I have pulled away and parked safely', 'flow-pulledaway', { id: s.id })
      };
    }
    var thankText = f.thankYouText === null || f.thankYouText === undefined ? composeThankYou(s) : f.thankYouText;
    /* price-photo-1: a photo HSF is saving by itself is not owed by the driver. */
    var photoOwed = f.checks.photo && !f.photoSent && stackPhotoStatus(s) !== 'SAVING' && stackPhotoStatus(s) !== 'SAVED' &&
      /* Practice told him two pages back that the photo saves itself and there is nothing to send. */
      !practiceState.active;
    /* CHECK THE PAYMENT (the old Complete step's first card): what this phone recorded, before he finishes. */
    var payLine = !paymentDue(s) ? noPayWords(s)
      : isPayLater(s) ? 'Not home, will pay later ($' + money(fromCents(stopDueCents(s))) + ' owed)'
      : r.payMethod === 'UNPAID' || !r.payMethod ? 'UNPAID $' + money(fromCents(stopDueCents(s)))
      : r.payMethod === 'SPLIT' ? 'Paid two ways: ' + splitWordsOf(s)
      : r.payMethod + (String(r.amountCollected || '').trim() === '' ? ' (amount not seen)' : ' $' + money(parseMoney(r.amountCollected)));
    var askPay = payAskDue(s);
    if (askPay) payQrPreload();
    return {
      html: rdPage('', [
        stepLabelHtml(s),
        '<h1 class="rd-h1">Text ' + esc(first) + ' thank you</h1>',
        '<p class="rd-sub" data-pay-line="1">Payment recorded: <b>' + esc(payLine) + '</b>' +
          (r.payerName ? ' (' + esc(r.payerName) + ')' : '') + '</p>',
        photoOwed ? rdBanner('photo-owed', 'The after photo is not sent yet', 'Send it to the owner when you have signal.',
          rdQuiet('I sent it', 'rd-photo-sent', { id: s.id })) : '',
        f.present !== false ? field('Something you talked about (optional)', textInput('stop.' + s.id + '.result.conversationTopic',
          r.conversationTopic, { placeholder: 'e.g. baseball season' }), 'Only if it is true. Leave it blank otherwise.') : '',
        rdReviewedThanks(s) ? '<p class="rd-sub" data-reviewed-thanks="1">' + esc(first) +
          ' already reviewed HSF. This text thanks them for it and gives our info to share with friends.</p>' : '',
        textArea('stop.' + s.id + '.flow.thankYouText', thankText, { rows: rdReviewedThanks(s) || rdReferralIncluded(s) ? 12 : 5 }),
        /* referral-any-1 (owner 2026-10-31): "an option for them to include the referral information". */
        rdReferralIncludeOffered(s) ? '<div data-referral-include="' + (rdReferralIncluded(s) ? 'on' : 'off') + '">' +
          rdTick('referralInclude', f.referralAnswer
            ? 'Put our info in it (' + first + ' said yes to referring friends)'
            : first + ' said yes to referring friends: put our info in it', rdReferralIncluded(s), 'rd-referral-include', { id: s.id }) +
          '</div>' : '',
        askPay ? '<p class="rd-sub" data-pay-ask="1">' + (isPayLater(s) && f.payLinkSentAt
          ? 'It tells ' + esc(first) + ' the payment details are in your pay link text.'
          : 'It ends by asking how ' + esc(first) + ' would like to pay. Send whichever code they pick.') + '</p>' : '',
        lastNameFlagHtml(s),
        rdTick('thankYouSent', 'I sent the thank-you', !!f.thankYouSent, 'flow-absent-check', { id: s.id }),
        rdReviewLinkTextHtml(s),
        /* The pay link, if it did not go from the payment page. */
        askPay && isPayLater(s) && !f.payLinkSentAt ? rdPayLinkHtml(s) : '',
        askPay ? rdPayCodesHtml(s) : '',
        rdReferralTextHtml(s),
        field('Anything the owner should know? (optional)', textArea('stop.' + s.id + '.result.issue', r.issue,
          { rows: 2, placeholder: 'Nothing' }))
      ]),
      actionbar: rdStepBar(rdTextBtn('Text ' + esc(first) + ' thank you', 'rd-thanks-text', { id: s.id }),
        rdMain('Finish the stop', 'finish-stop', { id: s.id }))
    };
  }

  /* The customer just finished, shown on the next customer's page until the on-my-way text is opened
     (driver-flow-next-1). Kept in memory only: a reload of the app simply does not show the line. */
  var rdJustDone = null;
  function rdJustDoneHtml(next) {
    var j = rdJustDone;
    if (!j || !next || j.next !== next.id || next.flow.etaTextOpenedAt || next.flow.etaTextSent) return '';
    var prev = getStop(j.id);
    if (!prev || prev.status !== 'COMPLETE') return '';
    var e = !serverOnlyDone(prev) ? obCompleteEntry(prev) : null;
    return '<p class="rd-sub rd-justdone" data-just-done="' + esc(prev.id) + '"><b>&#10003; ' +
      esc(prev.name || 'That stop') + ' is done.</b>' +
      (e && e.status !== 'SENT' ? ' <button type="button" class="btn rd-linkbtn" data-act="complete-share" data-id="' + esc(prev.id) +
        '">Send the owner the stop update</button>' : '') + '</p>';
  }

  /* D13. STOP DONE, AND WHAT IS NEXT. */
  function rdNextWords() {
    var next = nextPendingStop();
    if (!next) return '';
    if (reloadDue()) {
      var lp = loadPlace(activeLoad());
      return lp ? 'Go to ' + esc(lp.name || 'the reload') + ' to reload' : 'Back to the barn to reload';
    }
    var trip = tripWords(next);
    return '<b>' + esc(next.name || 'the next stop') + '</b>' + (trip ? ', ' + esc(trip.toLowerCase()) : '');
  }
  Screens.done = function (id) {
    var s = getStop(id);
    var next = nextPendingStop();
    var words = rdNextWords();
    return {
      title: 'Stop done',
      showBack: false,
      html: rdPage('rd--done', [
        '<div class="rd-done-check" aria-hidden="true">&#10003;</div>',
        next ? '<h1 class="rd-h1">Stop done.</h1>' : '<h1 class="rd-h1">Route done. Nice work.</h1>',
        next ? '<p class="rd-next" data-next="1">Next: ' + words + '.</p>'
          : (s ? '<p class="rd-next">' + esc(s.name || 'That stop') + ' is recorded.</p>' : ''),
        (function () {
          var place = next && reloadDue() ? (loadPlace(activeLoad()) || routeShape().barn || null) : (!next ? routeShape().barn || null : null);
          var addr = place && String(place.address || '').trim();
          if (!(next && reloadDue()) && next) return '';
          return '<p class="rd-label" style="margin-top:14px" data-barn-nav="1">' + (next ? 'Head to the reload' : 'Head back to the barn') + '</p>' +
            (addr ? navButtonsHtml(addr)
              : '<p class="rd-sub">No address for it on this phone. Call the owner if you need it.</p>');
        })(),
        /* THE COMPLETE UPDATE FOR THE OWNER (driver-parity-1): written to the Outbox by FINISH THE STOP, sent from
           here, where the old Complete step had its Share. Quiet, and never a nag on Home. */
        (function () {
          if (!s || serverOnlyDone(s)) return '';
          var e = obCompleteEntry(s);
          if (!e) return '';
          return e.status === 'SENT'
            ? '<p class="rd-sub" data-complete-update="sent">Stop update sent to the owner.</p>'
            : rdQuiet('Send the owner the stop update', 'complete-share', { id: s.id });
        })()
      ]),
      /* PUT IN THE ROUTE (owner 2026-10-20: pull away, the thank-you, then navigation to the next stop, or to the barn
         after the last one). The next stop opens on its arrival-time text with Google Maps and Waze on it (the old
         NAVIGATE / SEND ETA step); a reload or the end of the day gets the map to the barn or the reload point here. */
      actionbar: (function () {
        if (next && !reloadDue()) return rdMain('Go to ' + esc(next.name || 'the next stop'), 'rd-go', { id: next.id });
        return rdMain(next ? 'Next' : 'Finish the day', next ? 'goto-home' : 'goto-endroute');
      })()
    };
  };

  /* ---------- Home (D2, D4, D13, D14) ----------

     No status chips, no tiles, no route list: the next thing and one red button. Everything that used to sit in
     the tile grid is on Help. A problem that needs the driver (D14) is one banner at the top; the ones that make
     the next step unsafe (a changed route, a phone taken off HSF, saved work from a different route) also take
     the main button until they are handled. */
  function rdStuckWork() {
    try {
      if (!(window.HSF && HSF.shared && HSF.shared.status)) return false;
      var st = HSF.shared.status();
      if (!st || !st.paired) return false;
      if (st.dead > 0) return true;
      if (navigator.onLine === false || !HSF.shared.queuePending) return false;
      var old = Date.now() - 3 * 60 * 1000;
      return (HSF.shared.queuePending() || []).some(function (e) {
        var t = Date.parse((e && e.client_created_at) || '');
        return isFinite(t) && t < old;
      });
    } catch (e) { return false; }
  }
  function rdHomeBanner() {
    var st = null;
    try { st = window.HSF && HSF.shared && HSF.shared.status ? HSF.shared.status() : null; } catch (e) { st = null; }
    if (practiceState.active || previewMode()) return null;
    if (st && st.revoked) {
      return { block: true, html: rdBanner('revoked', 'This phone was taken off HSF.',
        'Your work on it is saved. If that was a mistake, choose your name again.',
        rdMain('Choose my name again', 'shared-reconnect')) };
    }
    if (st && st.recovery && st.recovery.verdict === 'DIFFERENT_ROUTE') {
      return { block: true, html: rdBanner('different-route', 'Your saved work is from a different route.',
        'Nothing was changed. Call the owner before you keep going.',
        phoneAction('Call the owner', settings.operatorPhone, 'btn--primary rd-main'),
        rdTextBtn('I called', 'shared-recover-dismiss')) };
    }
    /* After a closed day the newer route is the NEXT day, offered on Home itself (rd-next-route), not a change. */
    var closedDay = false;
    try { closedDay = !!dayClose().closed; } catch (e) { closedDay = false; }
    if (st && st.pendingUpdate && !closedDay && !st.pendingNewDay) {
      var rc = routeChangedWords(st);
      return { block: true, html: rdBanner(rc.key, rc.title, rc.text, rdMain('See my new route', 'rd-new-route')) };
    }
    var online = true;
    try { online = navigator.onLine !== false; } catch (e) { online = true; }
    if (online && offlineState.checked && !offlineState.ready) {
      return { block: false, html: rdBanner('offline', 'This phone isn’t ready to work offline.',
        'Do this while you still have signal.', rdMain('Get ready now', 'prepare-offline')) };
    }
    /* The night-before check that ran quietly behind "I'm ready" (D3) speaks up here only when it found
       something. Same reasons, same words as the check, worst first. */
    var r = APP_CHECK.result;
    if (r && !APP_CHECK.running && routeDayAhead()) {
      var stopping = checkStops(r).filter(function (c) { return c !== 'NO_ROUTE_ON_SERVER'; });
      if (stopping.length) {
        var w = checkWords(stopping[0]);
        var act = /^ROUTE_|STOP_COUNT/.test(stopping[0]) ? rdMain('Get my route again', 'route-get')
          : (/CACHE|SERVICE_WORKER|GENERATION/.test(stopping[0]) ? rdMain('Get ready now', 'prepare-offline')
            : rdMain('Check again', 'run-app-check'));
        return { block: false, html: rdBanner('phone-check', w.what, w.fix, act) };
      }
    }
    if (rdStuckWork()) {
      return { block: false, html: rdBanner('stuck', 'Some of your work hasn’t sent yet.',
        'It is saved on this phone. Try again when you have signal.', rdMain('Try again', 'shared-sync')) };
    }
    return null;
  }

  /* Was "I'm ready" tapped for this route day (D3)? Kept with the gear record, which names the driver. */
  function rdReadyFor(date) {
    var rec = gearRead();
    return !!(rec && rec.readyFor && rec.readyFor === date && (!rec.driver || String(rec.driver) === gearDriverId()) &&
      gearAll('night', date));
  }

  function rdOffline() {
    try { return navigator.onLine === false; } catch (e) { return false; }
  }
  /* TWO ROUTES COMING UP (practice-eta-1, owner 2026-10-21): Home leads with the nearest; the next one is a quiet line. */
  /* review-ref-1: one quiet line, only on a calm Home (the night before, a route done), only once he has named someone. */
  function rdMyRefsLine(v) {
    var w = myRefsWords(myRefs());
    if (w) v.lines.push('<p class="rd-sub" data-my-referrals="1">Your referrals: ' + esc(w) + '.</p>');
  }
  function rdLaterLine(v) {
    var later = (routeShape().laterDates || []).filter(function (x) { return x && x !== heldRouteDate(); });
    if (!later.length) return;
    var w = routeDayWord(later[0]);
    v.lines.push('<p class="rd-sub" data-later-route="' + esc(later[0]) + '">Also coming up: ' +
      esc(w === 'tomorrow' ? 'tomorrow, ' + routeDayName(later[0]) : routeDayName(later[0])) + '.</p>');
  }
  /* An earlier, unfinished day on the phone with a later route waiting on HSF (stale-route-1), or null. */
  function rdPendingNewDay() {
    try {
      if (practiceState.active || previewMode()) return null;
      var st = window.HSF && HSF.shared && HSF.shared.status ? HSF.shared.status() : null;
      var nd = st && st.pendingNewDay;
      return nd && nd.date ? nd : null;
    } catch (e) { return null; }
  }
  /* HSF has a route this phone is not showing (stale-route-1): a newer or different route waiting, or the last
     check named a route that is not the one on the phone. */
  function rdServerRouteNotShown() {
    try {
      if (practiceState.active || previewMode()) return false;
      var t = routeTruthNow();
      if (t.pendingUpdate) return true;
      return !!(t.server === 'ROUTE' && t.serverRouteId && t.serverRouteId !== t.routeId);
    } catch (e) { return false; }
  }
  function rdHomeView() {
    var ahead = routeDayAhead() && !shift.startedAt;
    var total = shift.stops.length;
    var startDone = rdBarnGearOk() || !!shift.startRouteSent;
    var next = nextPendingStop();
    var truth = routeTruthNow();
    var open = shift.stops.filter(function (s) { return s.status === 'PENDING' && s.flow.serviceStartedAt; });
    var v = { kicker: '', title: '', lines: [], main: '', quiet: '', text: '', extra: '' };
    var day = function (d) { var w = routeDayWord(d); return w === 'tomorrow' ? 'Tomorrow, ' + routeDayName(d) : routeDayName(d); };
    var stopsWord = function () {
      var n = nightCustomers().length;
      return n + ' stop' + (n === 1 ? '' : 's');
    };
    var by = barnByMin(routeShape().barnStartMin);

    var newDay = rdPendingNewDay();
    if (newDay) {
      /* TODAY'S ROUTE IS NEVER HIDDEN BEHIND AN EARLIER DAY (stale-route-1, 2026-10-23). HSF has a route for today
         (or a later day), and this phone still holds an earlier day with a stop not finished, which is never let go
         without him. Home says the route is there, why it is not on the screen yet, and one button gets it. */
      var nd = newDay.date, today0 = bizToday();
      var forToday = !today0 || nd <= today0;
      v.kicker = forToday ? 'Today, ' + routeDayName(nd) : day(nd);
      v.title = forToday ? 'Today’s route is ready' : 'Your ' + routeDayName(nd) + ' route is ready';
      v.lines.push('<p class="rd-sub" data-new-day="' + esc(nd) + '">' + esc(routeDayName(newDay.heldDate)) +
        '’s route is still on this phone' + (newDay.heldOpen > 0 ? ', with ' + newDay.heldOpen + ' stop' +
        (newDay.heldOpen === 1 ? '' : 's') + ' not finished' : '') + '.</p>');
      v.main = rdMain(truth.syncing ? 'Getting your route…' : (forToday ? 'Get today’s route' : 'Get my ' + routeDayName(nd) + ' route'), 'route-get');
    } else if (unresolvedDays.list.length && !ahead && !shift.startedAt) {
      var n0 = unresolvedDays.list.length;
      v.kicker = 'Before anything else';
      v.title = n0 === 1 ? 'One stop from an earlier day has nothing recorded' : n0 + ' stops from earlier days have nothing recorded';
      v.lines.push('<p class="rd-sub">A couple of questions each. If you do not remember, say so.</p>');
      v.main = rdMain('Finish ' + (n0 === 1 ? 'it' : 'them'), 'goto-unresolved');
    } else if (open.length > 1) {
      v.kicker = 'Delivery in progress';
      v.title = 'Which stop are you at?';
      v.extra = open.map(function (s) { return rdQuiet('Resume ' + esc(s.name || 'stop'), 'goto-stop', { id: s.id }); }).join('');
    } else if (open.length === 1) {
      v.kicker = 'Delivery in progress';
      v.title = open[0].name || 'this stop';
      if (townOf(open[0].address)) v.lines.push('<p class="rd-big">' + esc(townOf(open[0].address)) + '</p>');
      v.main = rdMain('Resume ' + esc(open[0].name || 'the stop'), 'goto-stop', { id: open[0].id });
    } else if (ahead) {
      /* D2: THE NIGHT BEFORE. What to prepare, nothing to start. */
      var d = heldRouteDate();
      var ready = rdReadyFor(d);
      v.kicker = day(d);
      v.title = ready ? 'You’re set for ' + routeDayWord(d) + '.'
        : (by === null ? 'Your route is ready' : 'Be at the barn by ' + clockOfMin(by));
      if (ready && by !== null) v.lines.push('<p class="rd-sub" data-barn-by="' + esc(clockOfMin(by)) + '">Be at the barn by ' + esc(clockOfMin(by)) + '</p>');
      v.lines.push('<p class="rd-sub">' + stopsWord() + '</p>');
      v.main = ready ? '' : rdMain(esc(prepareLabel()), 'goto-checkapp');
      if (ready) v.quiet = rdQuiet('See ' + (routeDayWord(d) === 'tomorrow' ? 'tomorrow’s' : esc(routeDayName(d)) + '’s') + ' stops', 'goto-checkapp');
      rdLaterLine(v);
      rdMyRefsLine(v);
      v.night = true;
    } else if (!shift.startedAt && !truth.hasRoute && !shift.manualMode) {
      /* NO ROUTE IS NOT A PROBLEM, AND THERE IS NO DEAD BUTTON (driver-walkthrough-fixes-1). When HSF has answered
         that nothing is sent yet, Home says when it comes, and offers what a driver can do meanwhile. A red button
         is shown only when the phone could not ask (no signal), where trying again does something. "Run today
         without a route" (an owner path) is on Help now, never on a new driver's first screen. */
      v.kicker = 'Today';
      if (truth.syncing) {
        v.title = 'Getting your route…';
      } else if (truth.server === 'NONE' || truth.server === 'DRAFT') {
        v.title = 'No route yet.';
        v.lines.push('<p class="rd-sub" data-no-route="1">It’ll be here the night before.' +
          (truth.server === 'DRAFT' ? ' It is still being planned.' : '') + '</p>');
        v.quiet = rdQuiet('Practice a stop', 'goto-practice') + rdQuiet('Days I can work', 'goto-availability');
        rdMyRefsLine(v);
        v.text = rdTextBtn('Check again', 'route-get');
      } else {
        v.title = 'No route on this phone yet';
        v.lines.push('<p class="rd-sub">' + esc(routeMissingWords(truth)) + '</p>');
        v.main = rdMain('Try again', 'route-get');
      }
    } else if (!shift.startedAt || !startDone || !shift.startRouteSent) {
      v.kicker = 'Today, ' + routeDayName(heldRouteDate() || bizToday());
      v.title = by === null ? stopsWord() + ' today' : 'Be at the barn by ' + clockOfMin(by);
      /* on-time-1: the countdown and I'm running late, on the route's own day until he checks in at the barn. */
      var onDay = heldRouteDate() && heldRouteDate() === bizToday() && !practiceState.active;
      if (by !== null && onDay && !barnCheckedIn()) {
        var cd = barnCountdown(by), said = lateSaid(heldRouteDate());
        if (cd) v.lines.push('<p class="rd-sub rd-countdown' + (cd.late ? ' rd-countdown--late' : '') + '" data-barn-countdown="' +
          esc(String(by)) + '">' + esc(cd.words) + '</p>');
        if (said) v.lines.push('<p class="rd-sub" data-late-said="' + esc(String(said.eta_minutes)) + '">You told HSF: there about ' +
          esc(clockOfMin(bizNowMin(Date.parse(said.expected_at)))) + '.</p>');
        v.quiet = rdQuiet(said ? 'Later than that?' : 'I\u2019m running late', 'goto-late');
      }
      if (by !== null) v.lines.push('<p class="rd-sub">' + stopsWord() + '</p>');
      /* barn-checkin-1: on the route's morning the first thing is "I'm at the barn"; Start today follows it. */
      v.main = needsBarnCheckin() ? rdMain('I\u2019m at the barn', 'barn-checkin') : rdMain('Start today', 'goto-start');
      rdLaterLine(v);
    } else if (next && reloadDue()) {
      var lp = loadPlace(activeLoad());
      v.kicker = 'Next';
      v.title = lp ? 'Go to ' + (lp.name || 'the reload') + ' to reload' : 'Back to the barn to reload';
      v.lines.push('<p class="rd-sub">' + esc(loadLabel(activeLoad())) + '</p>');
      /* loading-clarity-1: where and how much, before he gets there. */
      v.lines.push(loadStepsHtml(activeLoad(), true));
      /* It opens the load screen, where the loading is done and said (walkthrough 2026-10-22: "I'm loaded" claimed it). */
      v.main = rdMain('Load the truck', 'goto-load', { id: activeLoad() });
    } else if (next && loadCount() > 1 && !loadConfirmed(activeLoad())) {
      v.kicker = 'Next';
      v.title = 'Load the truck';
      v.lines.push('<p class="rd-sub">' + esc(loadLabel(activeLoad())) + '</p>');
      v.lines.push(loadStepsHtml(activeLoad(), true));
      v.main = rdMain('Load the truck', 'goto-load', { id: activeLoad() });
    } else if (next && loadCount() > 1 && !loadState(activeLoad()).leftBarnAt) {
      /* Loaded and still at the barn (DP1): GO is what records the truck leaving. */
      v.kicker = 'Loaded';
      v.title = 'Time to go';
      v.lines.push('<p class="rd-sub">' + esc(loadLabel(activeLoad())) + '</p>');
      v.main = rdMain('Go', 'load-left-barn', { id: activeLoad() });
    } else if (next) {
      /* D4: THE NEXT STOP. */
      v.kicker = 'Next stop';
      v.title = next.name || next.address || 'Next stop';
      if (townOf(next.address)) v.lines.push('<p class="rd-big">' + esc(townOf(next.address)) + '</p>');
      if (tripWords(next)) v.lines.push('<p class="rd-sub" data-trip="' + esc(tripWords(next)) + '">' + esc(tripWords(next)) + '</p>');
      v.main = rdMain('Go to ' + esc(next.name || 'the next stop'), 'rd-go', { id: next.id });
    } else if (total > 0) {
      var closed = false;
      try { closed = !!dayClose().closed; } catch (e) { closed = false; }
      v.title = 'Route done. Nice work.';
      rdMyRefsLine(v);
      if (closed) {
        v.lines.push('<p class="rd-sub">Your day is closed.</p>');
        /* THE NEXT ROUTE IS STILL ON THIS PHONE (driver-walkthrough-fixes-1: after FINISH DAY, Home forgot
           Saturday). Home leads with preparing for it, as it does from the moment a route is sent (owner 10/21). */
        var nextDay = (routeShape().laterDates || []).filter(function (x) { return x && x > (heldRouteDate() || ''); })[0];
        /* SENT AFTER THE CLOSE (checkpoint-fix-1, 2026-11-23): laterDates is copied onto the held route only on an "up
           to date" answer about it, and once this day is closed HSF answers with the next route instead, so a day the
           office approves after the close never reached that list (Home said "Your day is closed." and nothing more).
           The route HSF offered on its last check counts too when it is a later day than the one held. */
        var offered = '';
        try {
          var rt = routeTruthNow();
          offered = (rt && rt.server === 'ROUTE' && rt.serverRouteId && rt.serverRouteId !== rt.routeId &&
            ISO_DAY.test(String(rt.serverRouteDate || '')) && String(rt.serverRouteDate) > (heldRouteDate() || '')) ? String(rt.serverRouteDate) : '';
        } catch (e) { offered = ''; }
        if (offered && (!nextDay || offered < nextDay)) nextDay = offered;
        if (nextDay) {
          var nw = routeDayWord(nextDay);
          v.kicker = 'Next: ' + (nw === 'tomorrow' ? 'tomorrow, ' + routeDayName(nextDay) : routeDayName(nextDay));
          v.lines.push('<p class="rd-sub" data-next-route="' + esc(nextDay) + '">Your next route is ' +
            esc(nw === 'tomorrow' ? 'tomorrow' : routeDayName(nextDay)) + '.</p>');
          v.main = rdMain('Prepare for ' + esc(nw), 'rd-next-route', { date: nextDay });
        }
      } else {
        /* HSF refused the close (driver-close-1): said on Home too, so "route done" never reads as a closed day. */
        var dcH = null;
        try { dcH = dayClose(); } catch (e) { dcH = null; }
        if (dcH && dcH.refused) {
          var openH = refusedOpenStops(dcH);
          v.lines.push('<p class="rd-sub" data-close-refused-home="1">Your day is NOT closed.' + (openH.length
            ? ' HSF still has ' + (openH.length === 1 ? esc(openH[0].name) : openH.length + ' customers') + ' open.' : '') + '</p>');
        }
        v.main = rdMain('Finish the day', 'goto-endroute');
      }
    } else {
      v.kicker = 'Today';
      v.title = 'No stops yet';
      v.main = rdMain('Add your first stop', 'add-stop');
    }
    return v;
  }

  Screens.home = function () {
    /* A start from before the held route's day is taken back first, so nothing below reads it (4.20.14). */
    retireStaleStart();
    var v = rdHomeView();
    var banner = rdHomeBanner();
    /* "Turn on alerts" only while alerts are off and he can turn them on, and never once the route is started. */
    var a = alertsNow();
    var alertsBtn = (a && a.state === 'OFF' && !practiceState.active && !previewMode() && !shift.startedAt)
      ? '<div data-alerts="off">' + btn(a.busy ? 'Turning on…' : 'Turn on alerts', 'alerts-on', 'btn--ghost rd-quiet', null, a.busy) + '</div>'
      : '';
    var dim = banner && banner.block;
    var mainHtml = v.main;
    if (dim && mainHtml) mainHtml = mainHtml.replace(/<button /, '<button disabled ');
    var bar = (v.text || '') + (v.quiet || '') + alertsBtn + (mainHtml || '');
    return {
      title: 'High School Firewood',
      showBack: false,
      rd: true,
      html: (banner ? banner.html : '') +
        /* move-stop-1: a stop the office added (until he opens it) or moved to another driver (until he taps OK). */
        (banner && banner.block ? '' : officeNoticesHtml()) +
        /* NO SIGNAL IS NOT A PROBLEM, AND IT IS SAID (5.0H.52): one quiet line, never a chip. */
        (rdOffline() ? '<p class="rd-sub small" data-offline="1" style="margin:0 0 4px">No signal. Keep working: your work is waiting on this phone and sends itself.</p>' : '') +
        '<div class="rd rd--home' + (dim ? ' rd-dim' : '') + '" data-home="1"' +
          (v.night ? ' data-night-before="' + esc(heldRouteDate()) + '"' : '') + '>' +
          (v.kicker ? '<p class="rd-kicker">' + esc(v.kicker) + '</p>' : '') +
          '<h1 class="rd-h1">' + esc(v.title) + '</h1>' +
          v.lines.join('') + (v.extra || '') +
        '</div>',
      actionbar: bar ? (dim ? '<div class="rd-dim">' + bar + '</div>' : bar) : ''
    };
  };

  /* ---------- Which truck is he bringing (truck-pick-1, owner 2026-10-21) ----------

     Lowell texted "I'll be taking my dad's truck for the deliveries". The owner: "He should be able to select which
     truck he's choosing when he goes into the app." So a driver with two or more trucks is asked, once for the day,
     with one big button per truck, before anything else on the Prepare card and on Start today. "A different truck"
     is the old typed truck form, which now also puts that truck on his list so next time it is a button. With one
     truck nothing new appears: a question with one answer is not asked. The server says whether to ask
     (HSF.shared.dayTruckState); Practice and preview never ask and never send. */
  var dayTruckLoadedFor = {};
  var dayTruckChanging = {};
  function dayTruckInfo(date) {
    if (!date || practiceState.active || previewMode()) return null;
    var sh = window.HSF && HSF.shared;
    if (!sh || !sh.dayTruckState) return null;
    /* Asked again after a few minutes, so a truck Lyle picked for him meanwhile shows up without a reload. */
    if (sh.loadDayTruck && !(dayTruckLoadedFor[date] > Date.now() - 5 * 60000)) { dayTruckLoadedFor[date] = Date.now(); sh.loadDayTruck(date); }
    var d = sh.dayTruckState(date);
    return d && d.ask && d.trucks && d.trucks.length > 1 ? d : null;
  }
  function dayTruckWord(date) {
    return date === bizToday() ? 'today' : routeDayWord(date);
  }
  /* The question, when it is the next thing to do on this screen; '' otherwise. */
  function dayTruckQuestion(date) {
    var d = dayTruckInfo(date);
    if (!d || (d.chosen && !dayTruckChanging[date])) return '';
    var chosenId = d.chosen ? d.chosen.truck_id : '';
    return '<div class="rd-truckq" data-day-truck-q="' + esc(date) + '">' +
      '<h1 class="rd-h1">Which truck are you bringing ' + esc(dayTruckWord(date)) + '?</h1>' +
      d.trucks.map(function (t) {
        var on = t.truck_id === chosenId;
        return '<button type="button" class="btn rd-truckopt' + (on ? ' is-on' : '') + '" data-act="daytruck-pick"' +
          ' data-date="' + esc(date) + '" data-truck="' + esc(t.truck_id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
          esc(t.described_as || 'Truck') + '</button>';
      }).join('') +
      btn('A different truck', 'daytruck-other', 'btn--ghost rd-quiet', { date: date }) +
      '</div>';
  }
  /* "Truck: 2018 Chevrolet Silverado 1500", Change: once he has said. */
  function dayTruckRow(date) {
    var d = dayTruckInfo(date);
    if (!d || !d.chosen) return '';
    return '<div data-day-truck="' + esc(date) + '" data-truck="' + esc(d.chosen.truck_id) + '">' +
      rdRow('Truck: ' + esc(d.chosen.described_as || 'Truck'), 'daytruck-change', { date: date }, 'Change') + '</div>';
  }

  /* ---------- I'm running late (on-time-1) ----------
     One question, big buttons: how many more minutes? One tap tells HSF (kept on the phone with no signal and sent when
     there is) and goes back Home, which then says "You told HSF: there about 2:40 PM". */
  Screens.late = function () {
    var d = heldRouteDate() || bizToday();
    var by = barnByMin(routeShape().barnStartMin);
    return {
      title: 'Running late',
      showBack: true,
      rd: true,
      html: rdPage('', [
        '<h1 class="rd-h1">How many more minutes until you\u2019re at the barn?</h1>',
        by === null ? '' : '<p class="rd-sub">You were told ' + esc(clockOfMin(by)) + '.</p>',
        '<div class="rd-late-grid" data-late-choices="1">' + LATE_ETA_CHOICES.map(function (m) {
          return btn(m >= 60 ? (m === 60 ? '1 hour' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min') : m + ' min', 'late-eta',
            'btn--ghost rd-late-opt', { min: m, date: d });
        }).join('') + '</div>',
        '<p class="rd-sub small">HSF sees it right away and lets your customers know if they need to. Drive safe: no texting while driving.</p>'
      ])
    };
  };

  /* ---------- Prepare for tomorrow (D3) ----------

     The barn time, the stops (each opens the order, read only), and the three things that decide whether he can
     drive: his wheelbarrow, his strap and his blower or broom (owner 2026-10-24: all three on the same level).
     "I'm ready" also runs the phone check quietly; Home speaks up only if it failed. */
  Screens.checkapp = function () {
    if (departureListOn() && HSF.shared.readinessState && !HSF.shared.readinessState() && HSF.shared.loadReadiness) {
      HSF.shared.loadReadiness(readinessDate());
    }
    var d = heldRouteDate() || readinessDate();
    /* ONE TASK PER SCREEN: which truck first, when he has more than one and has not said. */
    var truckQ = dayTruckQuestion(d);
    if (truckQ) return { title: prepareLabel(), showBack: true, rd: true, html: rdPage('', [truckQ]) };
    var by = barnByMin(routeShape().barnStartMin);
    var y = (window.HSF && HSF.YOU_BRING) || {};
    var ticks = gearTicks('night', readinessDate());
    var defs = gearItemDefs();
    var allOn = gearAll('night', readinessDate());
    var truth = routeTruthNow();
    var stopsHtml = shift.stops.length
      ? '<ol class="rd-stops" data-night-stops="1">' + shift.stops.map(function (st, i) {
          var sub = [townOf(st.address), tripWords(st)].filter(Boolean).join(' · ');
          return '<li><a href="#/stop/' + esc(st.id) + '" data-night-customer="' + esc(st.id) + '">' +
            '<span class="rd-stops-n">' + (i + 1) + '</span><span><span class="rd-stops-name">' +
            esc(st.name || st.address || 'Customer') + '</span>' +
            (sub ? '<span class="rd-stops-sub">' + esc(sub) + '</span>' : '') + '</span></a></li>';
        }).join('') + '</ol>'
      : (truth.hasRoute ? '' : '<p class="rd-sub">' + esc(routeMissingWords(truth)) + '</p>' +
          rdQuiet(truth.syncing ? 'Getting your route…' : 'Get my route', 'route-get'));
    return {
      title: prepareLabel(),
      showBack: true,
      rd: true,
      html: rdPage('', [
        '<h1 class="rd-h1">' + esc(prepareLabel()) + '</h1>',
        by === null ? '' : '<div class="rd-box" data-barn-by="' + esc(clockOfMin(by)) + '">Be at the barn by <b>' +
          esc(clockOfMin(by)) + '</b></div>',
        dayTruckRow(d),
        shift.stops.length ? '<p class="rd-label" style="margin-top:6px">Your stops</p>' : '',
        stopsHtml,
        '<p class="rd-strong" style="margin-top:4px" data-gear="must-line">Bring your wheelbarrow, your strap and your blower or broom</p>',
        '<div data-gear="youbring" class="rd-ticks">' + defs.map(function (it) {
          var on = !!ticks[it.id];
          return '<label class="rd-tick' + (on ? ' is-on' : '') + '" data-gear-item="' + esc(it.id) + '">' +
            '<input type="checkbox" class="gear-cb" data-act="gear-tick" data-key="' + esc(it.id) + '" data-ctx="night"' +
              (on ? ' checked' : '') + '>' +
            '<span class="rd-tick-box" aria-hidden="true">&#10003;</span>' +
            '<span class="rd-tick-txt">' + esc(it.short || it.text) + '</span></label>';
        }).join('') + '</div>',
        y.must ? '<p class="rd-sub small">' + esc(y.must) + '.</p>' : '',
        /* The whole checklist stays here (owner walkthrough round 2: a driver who kept his shirt can say so the night
           before); HSF GIVES YOU under it says what HSF hands him at the barn. */
        rdChecklistHtml('Also bring (tap each one)'),
        hsfGivesHtml(true),
        '<p class="rd-sub small" data-meter-note="1">You tick the moisture meter at the barn, with the wheelbarrow, the strap and the blower or broom.</p>'
      ]),
      /* Never "ready" on evidence it does not have: with no route on the phone there is nothing to be ready for. */
      actionbar: rdMain('I’m ready', 'rd-ready', null, !allOn || !truth.hasRoute,
        !truth.hasRoute ? 'Your route is not on this phone yet.'
          : (defs.length === 3 ? 'Tick all three first: your wheelbarrow, your strap and your blower or broom.' : 'Tick them all first.'))
    };
  };

  /* ---------- Start today (the gear check before the route) ----------

     Asked fresh at the barn on the route's morning, as the owner ruled (10/17: no wheelbarrow or strap means you
     can't drive; 10/24: the blower or broom on the same level): a tick from last night does not count. These are the
     server's WHEELBARROW, STRAPS and BLOWER_BROOM rows (with the moisture meter)
     (Lyle sees them), or this phone's own when it has no list. On a one-load day the load itself is the third
     tick, because it is what tells every stop there is enough wood on the truck. Fuel, water, the shirt and the
     rest of the departure checklist are on Help. */
  function rdBarnRows() {
    var rows = [];
    if (departureListOn()) {
      var rd = readinessData();
      var date = readinessDate(), routeId = readinessRouteId();
      (rd && rd.items || []).filter(function (i) { return !!BARN_NOW[i.key]; }).forEach(function (i) {
        rows.push({ html: rdTick(i.key, i.label + (i.state === 'PROBLEM' ? ' (problem reported)' : ''), departureAnswered(i),
          'rdy-toggle', { date: date, route: routeId }, { standout: true }), ok: departureAnswered(i) && i.state !== 'PROBLEM' });
      });
      if (!rd) rows.push({ html: '<p class="rd-sub">Checking with HSF…</p>', ok: false, pending: true });
    } else {
      SOP.START_CHECKLIST.filter(function (i) { return !!i.today; }).forEach(function (i) {
        rows.push({ html: rdTick(i.id, i.text, localTicked(i), 'toggle-start', null, { standout: true }), ok: localTicked(i) });
      });
    }
    if (loadCount() <= 1) {
      var li = SOP.START_CHECKLIST.filter(function (i) { return i.id === 'load'; })[0];
      if (li) rows.push({ html: rdTick('load', li.text, !!shift.startChecklist.load, 'toggle-start'), ok: !!shift.startChecklist.load });
    }
    return rows;
  }
  /* THE WHOLE CHECKLIST, IN FRONT OF HIM (owner walkthrough round 2, 2026-10-22: Help's "prepare" only said strap and
     wheelbarrow). Every other item on HSF's departure list (fuel, phone and charger, water, gloves and boots,
     weather gear, the HSF shirt, location sharing), each a tap-to-check recorded on that list (rdy-toggle). They
     are the list's optional items, so they never hold the truck: what blocks leaving is rdBarnGearOk (the
     wheelbarrow, the strap, the blower or broom and the moisture meter, asked fresh at the barn; the server refuses
     the same). */
  function rdChecklistRows() {
    if (!departureListOn()) {
      return SOP.START_CHECKLIST.filter(function (i) { return !i.today && i.id !== 'load' && i.stage === 'pre'; }).map(function (i) {
        return rdTick(i.id, i.text, localTicked(i), 'toggle-start');
      });
    }
    var rd = readinessData();
    var date = readinessDate(), routeId = readinessRouteId();
    return (rd && rd.items || []).filter(function (i) { return !i.system && !BARN_NOW[i.key] && i.optional; }).map(function (i) {
      return rdTick(i.key, i.label + (i.state === 'PROBLEM' ? ' (problem reported)' : ''), departureAnswered(i), 'rdy-toggle',
        { date: date, route: routeId });
    });
  }
  function rdChecklistHtml(title) {
    var rows = rdChecklistRows();
    if (!rows.length) return departureListOn() && !readinessData() ? '<p class="rd-sub">Checking the checklist with HSF…</p>' : '';
    return '<p class="rd-label" style="margin-top:14px" data-checklist-title="1">' + esc(title) + '</p>' +
      '<div class="rd-ticks" data-checklist="1">' + rows.join('') + '</div>';
  }
  function rdBarnGearOk() {
    if (legacyStartComplete()) return true;
    var rows = rdBarnRows();
    return rows.length > 0 && rows.every(function (r) { return r.ok; });
  }
  Screens.start = function () {
    if (departureListOn() && HSF.shared.readinessState && !HSF.shared.readinessState() && HSF.shared.loadReadiness) {
      HSF.shared.loadReadiness(readinessDate());
    }
    /* I'M AT THE BARN FIRST (barn-checkin-1). One tap when he pulls in: HSF records the time and where the phone is. It
       never blocks anything: wherever the phone is, the tap is recorded and the gear comes next. */
    if (needsBarnCheckin()) {
      var byC = barnByMin(routeShape().barnStartMin);
      return {
        title: 'Start today',
        showBack: true,
        rd: true,
        html: rdPage('', [
          '<p class="rd-kicker">Today, ' + esc(routeDayName(heldRouteDate() || bizToday())) + '</p>',
          '<h1 class="rd-h1">At the barn?</h1>',
          byC === null ? '' : '<div class="rd-box" data-barn-by="' + esc(clockOfMin(byC)) + '">Be at the barn by <b>' +
            esc(clockOfMin(byC)) + '</b></div>',
          '<p class="rd-sub" data-checkin-ask="1">Tap when you pull in at the barn. HSF records the time and where your phone is.</p>'
        ]),
        actionbar: rdMain('I\u2019m at the barn', 'barn-checkin')
      };
    }
    var truckDay = heldRouteDate() || bizToday();
    var truckQ = dayTruckQuestion(truckDay);
    if (truckQ) return { title: 'Start today', showBack: true, rd: true, html: rdPage('', [truckQ]) };
    var y = (window.HSF && HSF.YOU_BRING) || {};
    var rows = rdBarnRows();
    var ok = rdBarnGearOk();
    var t = routeTruthNow();
    var haveRoute = t.hasRoute || !!shift.manualMode;
    var label = loadCount() > 1 ? 'Load the truck' : 'Start the route';
    var startWhy = !haveRoute ? 'Get today’s route first.'
      : (rows.length === 2 ? 'Tick both first. They have to be in your truck right now.'
        : 'Tick all ' + rows.length + ' first. They have to be in your truck right now.');
    return {
      title: 'Start today',
      showBack: true,
      rd: true,
      html: rdPage('', [
        '<p class="rd-kicker">Today, ' + esc(routeDayName(heldRouteDate() || bizToday())) + '</p>',
        '<h1 class="rd-h1">In your truck right now?</h1>',
        checkinLineHtml(),
        y.must ? '<p class="gear-must-line" data-gear="must-line">' + esc(y.must) + '</p>' : '',
        '<div class="rd-ticks" data-gear="barn">' + rows.map(function (r) { return r.html; }).join('') + '</div>',
        rdChecklistHtml('The rest of the checklist (tap each one)'),
        /* What goes on the truck stays one tap away (the load screen, its count when the day has one). */
        haveRoute && loadCount() <= 1 && loadHasFill(1) ? '<p class="rd-sub" data-fill-load="1">' + esc(FILL_LOAD_WORDS) + '</p>' : '',
        /* loading-clarity-1: a one-load day is loaded from here, so where and how much is said here too. */
        haveRoute && loadCount() <= 1 && !loadConfirmed(1) ? loadStepsHtml(1, true) : '',
        haveRoute && loadCount() <= 1 && shift.stops.length ? rdQuiet('See what goes on the truck', 'goto-load', { id: 1 }) : '',
        haveRoute ? '' : '<p class="rd-sub">Today\u2019s route is not on this phone yet. ' + esc(routeMissingWords(t)) + '</p>' +
          rdQuiet(t.syncing ? 'Getting your route…' : 'Get today’s route', 'route-get'),
        /* The old Start shift's other parts (driver-parity-1), quiet under the three ticks: the truck, the rest of the
           departure checklist (fuel, water, shirt and the rest, optional since the 10/19 server change), and the start
           notice for a day that starts away from the barn. */
        '<div class="rd-list" data-start-more="1" style="margin-top:14px">' +
          (dayTruckRow(truckDay) || rdRow('Truck: ' + esc(truckLabel()), 'goto-truck', null, 'Different truck today? Tap here')) +
          rdRow('Something missing or broken?', 'goto-readiness', null, 'Tell HSF on the full list') +
          rdRow('Starting away from the barn?', 'goto-startroute', null, 'Send the owner a start notice') +
          /* The old Start shift's weather check (CHECK WEATHER, Apple Weather preferred); it never blocks the route. */
          rdLinkRow('Check the weather<small>Apple Weather works too. It never stops the route.</small>', 'https://weather.com',
            ' target="_blank" rel="noopener" data-weather="1"') +
        '</div>'
      ]),
      actionbar: rdMain(label, 'start-route-now', null, !(ok && haveRoute), startWhy)
    };
  };

  /* ---------- Help (D15) ----------

     Everything that is not the next thing. Calling the owner first, then what you might need at a stop, then
     learning, then settings. "Turn on alerts" is here only while alerts are off. The texting app is named only
     here ("Texting with"). The departure checklist and the ETA text, taken out of the day's path, are here. */
  var TEXTING_APPS = [['MESSAGES', 'Messages'], ['GOOGLE_VOICE', 'Google Voice'], ['QUO', 'Quo']];
  function textingAppName() {
    var k = settings.textingApp || 'MESSAGES';
    var hit = TEXTING_APPS.filter(function (x) { return x[0] === k; })[0];
    return hit ? hit[1] : 'Messages';
  }
  function rdRow(label, act, data, sub) {
    return btn('<span class="rd-row-txt">' + label + (sub ? '<small>' + sub + '</small>' : '') + '</span>', act, 'rd-row', data);
  }
  function rdLinkRow(label, href, attrs) {
    return '<a class="btn rd-row" href="' + esc(href) + '"' + (attrs || '') + '><span class="rd-row-txt">' + label + '</span></a>';
  }
  /* MY REFERRALS (review-ref-1, owner Bray 2026-11-14: a friend a driver names at the door counts as his referral, shown
     to him "so it's a clear way for the guys to level up"). The server's count of HIS friends named at the door, how many
     ordered and were delivered; read every few minutes when he is not mid-delivery. Nothing about pay. */
  var myRefsAskedAt = 0;
  function myRefs() {
    var sh = window.HSF && HSF.shared;
    if (!sh || !sh.myReferrals || practiceState.active || previewMode()) return null;
    if (sh.loadMyReferrals && Date.now() - myRefsAskedAt > 5 * 60000) { myRefsAskedAt = Date.now(); sh.loadMyReferrals(); }
    return sh.myReferrals();
  }
  function myRefsWords(r) {
    if (!r || !(r.named > 0)) return '';
    return r.named + (r.named === 1 ? ' friend' : ' friends') + ' named at the door, ' + (r.ordered || 0) + ' ordered';
  }
  function myRefsSheet() {
    var r = myRefs() || { named: 0, ordered: 0, delivered: 0, recent: [] };
    var big = function (n, words) {
      return '<div class="card" style="text-align:center"><p class="rd-h1" style="margin:0">' + esc(String(n || 0)) + '</p>' +
        '<p class="rd-sub" style="margin:0">' + esc(words) + '</p></div>';
    };
    openSheet('My referrals',
      '<div data-my-referrals-sheet="1">' +
      big(r.named, 'friends named at the door') + big(r.ordered, 'of them ordered') + big(r.delivered, 'delivered') +
      ((r.recent || []).length ? '<p class="rd-sec">Latest</p><div class="rd-list">' + r.recent.map(function (x) {
        return '<p class="rd-sub">' + esc(x.friend || 'A friend') + (x.ordered ? ': ordered' : '') + '</p>';
      }).join('') + '</div>' : '') +
      '<p class="small muted" style="margin-top:8px">Every customer who has already reviewed us gets asked for a referral. ' +
      'Get the friend’s name and number. When they order, the delivery is yours.</p></div>');
  }

  Screens.help = function () {
    var s = midDeliveryStop() || nextPendingStop();
    var started = !!shift.startedAt;
    var a = alertsNow();
    var who = firstNameOf(pairedName() || canonicalDriverName() || '') || pairedName() || '';
    var callOwner = settings.operatorPhone
      ? phoneAction('Call the owner', settings.operatorPhone, 'btn--primary rd-main')
      : '<p class="rd-sub">No phone number for the owner is set on this phone.</p>';
    var atStop = [
      s ? '<button type="button" class="btn rd-row" data-zoom-order="' + esc(s.id) + '"><span class="rd-row-txt">Show the customer their order</span></button>' : '',
      s && s.status === 'PENDING' ? rdRow('They want to change the order', 'goto-change', { id: s.id }) : '',
      s ? rdRow('Customer details and notes', 'goto-stopcard', { id: s.id }) : '',
      rdRow('Package photos and QR codes', 'goto-resources'),
      /* pay-later-1: a customer who answers "Zelle" after he has driven on gets the code from here. */
      rdRow('Send a payment code (Zelle or Venmo)', 'goto-paycodes'),
      rdRow('Order calculator', 'goto-calculator'),
      s && s.status === 'PENDING' && started ? rdRow('Text a new arrival time', 'goto-eta', { id: s.id }) : '',
      s ? '<button type="button" class="btn rd-row" data-show-customer="' + esc(s.id) + '"><span class="rd-row-txt">Show customer (photos and codes)</span></button>' : '',
      rdRow('All my stops', 'goto-stops'),
      /* The required messages (driver-parity-1): every update for the owner, sent or still to send. */
      rdRow('Messages to the owner', 'goto-outbox', null, obPending().length ? obPending().length + ' still to send' : 'All sent'),
      started ? rdRow('Ask the owner for help or a reload', 'goto-operator') : '',
      rdRow('Count what is on my truck', 'goto-loadcheck'),
      rdRow('Prepare for my next route', 'goto-checkapp'),
      /* Help points to the checklist; the checklist itself is on Prepare and Start today (owner round 2). */
      rdRow('Before you leave checklist', 'goto-checklist', null, 'It is on Prepare and on Start today'),
      rdRow('Something missing or broken?', 'goto-readiness', null, 'Tell HSF on the full list'),
      started ? rdRow('Finish the day', 'goto-endroute') : '',
      /* An owner path (driver-walkthrough-fixes-1: it was on a new driver's first screen). */
      !started && !routeTruthNow().hasRoute && !shift.manualMode
        ? rdRow('Run today without a route', 'manual-mode', null, 'Only when the owner tells you to') : ''
    ].filter(Boolean).join('');
    return {
      title: 'Help',
      showBack: true,
      noHelp: true,
      rd: true,
      html: rdPage('', [
        '<h1 class="rd-h1">Help</h1>',
        callOwner,
        /* ALWAYS HERE WHEN HSF HAS A ROUTE THIS PHONE IS NOT SHOWING (stale-route-1). */
        rdServerRouteNotShown()
          ? '<div class="rd-list" data-help-route-get="1">' +
              rdRow('Get today’s route', 'route-get', null, 'HSF has a route this phone is not showing') + '</div>'
          : '',
        '<p class="rd-sec">At a stop</p><div class="rd-list">' + atStop + '</div>',
        '<p class="rd-sec">Learn</p><div class="rd-list">' +
          rdRow('How we do things (SOP)', 'goto-reference') +
          rdRow('Practice a stop', 'goto-practice') +
        '</div>',
        '<p class="rd-sec">Settings</p><div class="rd-list">' +
          (a && (a.state === 'OFF') ? rdRow('Turn on alerts', 'alerts-on') : '') +
          (a && (a.state === 'NEEDS_HOME_SCREEN' || a.state === 'BLOCKED') ? rdRow('Turn on alerts', 'goto-setup', null, 'How to, on this phone') : '') +
          rdRow('Days I can work', 'goto-availability') +
          rdRow('My referrals', 'goto-referrals', null, esc(myRefsWords(myRefs()) || 'Friends you name at the door count for you')) +
          rdRow('My truck', 'goto-mytruck') +
          rdRow('Texting with', 'texting-pick', null, esc(textingAppName())) +
          rdRow('This phone', 'goto-setup', null, 'Offline, location, privacy, version') +
          (pairedName() ? rdRow('Not ' + esc(who) + '? Switch driver', 'shared-unpair') : '') +
        '</div>'
      ])
    };
  };

  /* "Texting with": the only place the texting service is named. Messages opens the customer's thread as it
     always did; for another app the words are copied and the driver pastes them there. */
  function rdPickTexting() {
    openModal({
      title: 'Texting with',
      bodyHtml: '<div class="rd-choices">' + TEXTING_APPS.map(function (x) {
        return rdChoice(x[1], 'texting-set', (settings.textingApp || 'MESSAGES') === x[0], { v: x[0] });
      }).join('') + '</div>',
      confirmLabel: 'Done'
    });
  }

  /* THE WHOLE CUSTOMER CARD, ONE TAP FROM HELP (driver-redesign-1). The pages of a delivery show only what each
     step needs; everything else about the customer (the order lines, notes, a make-good, the trip, CORRECT WHAT
     THEY TOOK, Edit card, Call customer) is still here, unchanged, for the stop he is at. */
  Screens.stopcard = function (id) {
    var s = getStop(id);
    if (!s) return notFound();
    return { title: s.name || 'Customer', showBack: true, rd: true,
      html: '<h1 class="rd-h1" style="margin:8px 0 14px">' + esc(s.name || 'Customer') + '</h1>' + customerCardHtml(s) };
  };

  /* My truck: the truck HSF plans with (the server's, drawn by the shared layer) on its own page. */
  /* MY TRUCK: THE TITLE FIRST, EVERY TRUCK LISTED (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: the
     server's card was drawn above the title, so "My truck" read twice and upside down, and only one of Jake's two
     trucks was there). The list is HSF's own list of his trucks (the same one "Which truck are you bringing?" asks
     from), with what each carries in Juniors. The shared layer's card (change a truck, or add one) goes under it. */
  var myTruckLoadedAt = 0;
  Screens.mytruck = function () {
    var date = heldRouteDate() || bizToday();
    var sh = window.HSF && HSF.shared;
    var d = null;
    try {
      /* Read fresh each time the page is opened (a truck added since shows), never more than every 20 seconds. */
      if (sh && sh.loadDayTruck && !practiceState.active && !(myTruckLoadedAt > Date.now() - 20000)) {
        myTruckLoadedAt = Date.now(); dayTruckLoadedFor[date] = Date.now(); sh.loadDayTruck(date);
      }
      d = sh && sh.dayTruckState ? sh.dayTruckState(date) : null;
    } catch (e) { d = null; }
    var trucks = (d && d.trucks) || [];
    var chosenId = d && d.chosen ? d.chosen.truck_id : '';
    var carries = function (t) {
      var c = Number(t.capacity_juniors);
      if (t.capacity_evidence === 'UNKNOWN' || !isFinite(c) || c <= 0) return 'How much it carries is not measured yet.';
      return 'Carries about ' + oneDp(c) + ' Junior' + (c === 1 ? '' : 's') + '.';
    };
    var list = trucks.length
      ? '<div class="rd-list" data-my-trucks="' + trucks.length + '">' + trucks.map(function (t) {
          return '<div class="rd-box" data-truck-row="' + esc(t.truck_id) + '" style="margin-bottom:10px">' +
            '<b>' + esc(t.described_as || 'Truck') + '</b>' +
            '<span class="rd-check-row">' + esc(carries(t)) + '</span>' +
            (t.truck_id === chosenId ? '<span class="rd-check-row" data-truck-chosen="1">Bringing it ' + esc(dayTruckWord(date)) + '.</span>' : '') +
          '</div>';
        }).join('') + '</div>'
      : '';
    return { title: 'My truck', showBack: true, rd: true,
      html: rdPage('', ['<h1 class="rd-h1">' + (trucks.length > 1 ? 'My trucks' : 'My truck') + '</h1>',
        '<p class="rd-sub">' + (trucks.length > 1 ? 'The trucks HSF plans your days with.' : 'The truck HSF plans your day with.') + '</p>',
        list,
        '<div id="myTruckSlot" data-my-truck-card="1"></div>']) };
  };

  /* THE ETA TEXT, FROM HELP (removed from the stop pages by the design). The same message, the same +5 minute
     buffer, the same ETA_SENT record and the same "call when a promise is at risk" rule, only no longer a gate
     a driver has to clear before he can drive. */
  Screens.eta = function (id) {
    var s = getStop(id);
    if (!s) return notFound();
    var f = s.flow;
    var told = f.mapsArrival ? addMinutes(f.mapsArrival, 5) : '';
    var breach = told ? promiseBreach(s, told) : null;
    var text = '';
    if (told) {
      var def = SOP.MESSAGES.preArrival({ partOfDay: partOfDay(told, true), title: s.title, name: s.name,
        driver: shift.driverName || '[DRIVER NAME]', eta: fmtTime12(told) || '[ETA]', pays: paymentDue(s) });
      text = f.prearrivalText === null || f.prearrivalText.indexOf(fmtTime12(told)) === -1 ? def : f.prearrivalText;
    }
    return {
      title: 'Arrival text', showBack: true, rd: true,
      html: rdPage('', [
        '<h1 class="rd-h1">Text ' + esc(rdFirst(s)) + ' when you will be there</h1>',
        '<p class="rd-label">What time does your map say you get there?</p>',
        field('Map arrival time', textInput('stop.' + s.id + '.flow.mapsArrival', f.mapsArrival, { type: 'time' })),
        told ? '<p class="rd-sub">The text says ' + esc(fmtTime12(told)) + ' (5 minutes to spare).</p>' : '',
        /* CALL WHEN THE PROMISE IS AT RISK (P2R): the live estimate against the window HSF actually promised. */
        breach ? rdBanner('promise', 'Call the customer', 'You will get there at ' + fmtTime12(told) + '. They were promised ' +
          promiseWords(s) + (breach.kind === 'LATE' ? '. This runs about ' + breach.by + ' minutes past it.'
            : '. This is about ' + breach.by + ' minutes early.') + ' A text is not enough when a promise moves.',
          phoneAction('Call ' + esc(rdFirst(s)), s.phone, 'btn--primary rd-main')) : '',
        told ? textArea('stop.' + s.id + '.flow.prearrivalText', text, { rows: 5 }) : '',
        told ? lastNameFlagHtml(s) : ''
      ]),
      actionbar: told
        ? rdStepBar(f.etaTextSent ? '' : rdTextBtn('I sent it', 'rd-eta-sent', { id: s.id }),
            rdMain('Text ' + esc(rdFirst(s)), 'prearrival-text', { id: s.id }))
        : rdMain('Text the customer', 'noop', null, true, 'Type the arrival time first.')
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

  /* ---------- Start shift checklist ---------- */

  function startChecklistApplicable(item) {
    /* The SOP conditions the Zelle item on "once configured". */
    if (item.id === 'zelle' && !zelleRecipient()) return false;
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
  var DEPARTURE_AT_BARN = { HSF_SHIRT: 1, MOISTURE_METER: 1, LOCATION: 1, WHEELBARROW: 1, STRAPS: 1, BLOWER_BROOM: 1 };
  /* IN MY TRUCK RIGHT NOW (owner 2026-10-17; the blower or broom too since 2026-10-24). The wheelbarrow, the strap
     and the blower or broom are asked fresh at the barn, in
     START TODAY's red block, and a tick counts only on the business day it was made: one from last night
     (on the server list, or on this phone) is not an answer this morning. The server judges the same
     (readiness.mjs today_only). Both days are read from instants, so a suite that pretends "today" is a
     fixture Saturday still compares a tap with the moment it is now. */
  var BARN_NOW = { WHEELBARROW: 1, STRAPS: 1, BLOWER_BROOM: 1, MOISTURE_METER: 1 };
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
              'Package photos and payment and review codes are saved on this phone.' +
              (check && Number(check.photos_expected) > 0 ? (Number(check.photos_expected) === 1 ? ' So is the customer\u2019s photo.'
                : ' So are the ' + Number(check.photos_expected) + ' customer photos.') : ''));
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
  /* What still holds the truck: a required item not answered, or a required item reported as a problem. An
     optional item marked missing never does (it goes up with the departure as outstanding). */
  function departureNamesMissing(rd) {
    return ((rd && rd.missing) || []).map(function (m) { return m.label; })
      .concat(((rd && rd.items) || []).filter(function (i) { return i.state === 'PROBLEM' && !i.optional; })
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
        /* THE DEPARTURE CHECK IS START TODAY (driver-redesign-1, owner's decision 2026-10-18). The server's
           required items are now exactly what START TODAY asks (the wheelbarrow, the strap, the blower or broom, the moisture meter)
           and the system LOAD CHECKED, so after START TODAY this is an ordinary departure. The rest of the list is
           optional, on Help; only what the driver marked missing there goes up as outstanding. A required item
           that is somehow still open (a tick that never landed) is asked about here, and LEAVE ANYWAY stays the
           driver's own choice, never the phone's. */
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

  /* ---------- WHICH WOOD IS ON THE TRUCK (wood-at-barn-1, owner 2026-10-24 9:40 PM) ----------

     "When these guys get wood, they're going to need a feature (if they're delivering a Junior) to say if it's
     Mexican wood or normal wood that they have. This needs to be perfect. I'm not going to be able to tell you
     that." So at the barn, once per load, before anything else on the load screen, ONE question with two big
     buttons: MEXICAN WOOD / NORMAL WOOD, each with its Junior count from the stops' own revision, the approved wood lit.
     His answer is every stop on that load: their piece targets and the load's count target follow it, the
     package prices do not. Recorded on the phone first and sent as a WOOD_LOADED load event (queued offline,
     one write key per answer), and again with LOAD READY. Asked only when the stops' revision knows two woods. */
  function loadWoodMatters(n) {
    return stopsInLoad(n).some(function (s) { return s.status === 'PENDING' && stopWoodMatters(s); });
  }
  function loadWoodDue(n) {
    if (loadWoodOf(n) || !loadWoodMatters(n)) return false;
    var st = (shift.loads && shift.loads[String(n)]) || {};
    return !st.confirmedAt && !st.leftBarnAt;
  }
  /* The wood the load was planned in: what most of its stops were approved as (secondary on a tie or none,
     price-calc-1: it was NORMAL, against the owner's 11/8 rule). */
  function loadApprovedWood(n) {
    var m = 0, k = 0;
    stopsInLoad(n).forEach(function (s) { if (stopWoodMatters(s)) { if (approvedWoodOf(s) === 'MEXICAN') m++; else k++; } });
    return k > m ? 'NORMAL' : 'MEXICAN';
  }
  function loadWoodPricing(n) {
    var st = stopsInLoad(n).filter(function (s) { return stopWoodMatters(s); })[0];
    return st ? st.woodPricing : null;
  }
  function juniorCountIn(n, wood) {
    var wp = loadWoodPricing(n);
    if (!wp) return null;
    var pk = Pricing.packagesForWood(wp.packages, wp.woodCounts || null, wood);
    return pk && pk.JUNIOR ? Number(pk.JUNIOR.count) : null;
  }
  /* THE COUNT TARGET IN THE WOOD HE LOADED. The approved target was worked out in the approved wood; when every
     stop on the load is still that wood, it is used exactly as sent. Otherwise it is worked out again the one way
     count.ts does: ceil(pieces x 1.05) over the load's stops, each in the wood now on the truck. */
  function loadCountTarget(n, bev) {
    var t = bev && bev.count === 'COUNT' && Number(bev.count_target_pieces) > 0 ? Number(bev.count_target_pieces) : null;
    if (t === null || !loadWoodOf(n)) return t;
    var changed = stopsInLoad(n).some(function (s) { return stopWoodMatters(s) && stopWood(s) !== approvedWoodOf(s); });
    if (!changed) return t;
    var p = loadPlannedPieces(n);
    return p ? Math.ceil((p * 105) / 100) : t;
  }
  function loadWoodLineHtml(n) {
    var w = loadWoodOf(n);
    if (!w) return '';
    var jr = juniorCountIn(n, w);
    return '<div class="note note--info" data-load-wood="' + w + '"><strong>' + esc(WOOD_WORDS[w]) + ' on the truck.</strong>' +
      (jr ? ' A Junior is about ' + jr + ' pieces.' : '') +
      (loadConfirmed(n) || loadState(n).leftBarnAt ? '' : ' ' + rdTextBtn('Change', 'load-wood-change', { id: n })) + '</div>';
  }
  /* ---------- WHERE AND HOW MUCH, ONE LINE PER CUSTOMER (loading-clarity-1, owner Bray 2026-11-24 noon) ----------

     "It's many times unclear what pile they should be pulling from ... they should always be pulling from a trailer if
     it's in there ... They should always have secondary, by the way, unless we explicitly tell them." and "it's not
     clear when they should just be loading as much as possible and when they should be counting."

     Every load now opens with numbered steps, one big line each: WHERE (the TRAILER when the office says it has wood,
     the SENIOR pile for a Senior, PRIMARY only when the order says so, else SECONDARY) and HOW MUCH (COUNT and the
     exact pieces, or FILL). The rule and the words are pricing.js loadingSteps (one place); the phone hands it each
     customer still to deliver on the load, in the stop's own wood and revision. */
  function trailerHasWood() {
    var l = routeShape().loading;
    return !!(l && l.trailerHasWood);
  }
  function loadStepLines(n) {
    return stopsInLoad(n).filter(function (s) { return s.status === 'PENDING'; }).map(function (s) {
      var senior = s.seniorDelivery || null;
      var fill = isFillStop(s);
      /* In the wood HSF said for this customer (the plan's), so a primary order next to secondary ones keeps its own
         count whatever single wood the load question was answered with. */
      var pk = stopWoodMatters(s) ? pkForWood(s, approvedWoodOf(s)) : stdPk(s);
      var pieces = senior ? seniorPiecesOf(s) : (fill ? null : (stopTargetCount(s, pk) || null));
      return { who: s.name || s.address || 'Customer', what: senior ? 'Senior' : pkgLabel(s), pieces: pieces,
        fill: fill, wood: approvedWoodOf(s), senior: senior };
    });
  }
  function loadSteps(n) {
    var bev = barnEventFor(n);
    return Pricing.loadingSteps ? Pricing.loadingSteps(loadStepLines(n),
      { trailerHasWood: trailerHasWood(), loadCount: bev ? bev.count : null }) : [];
  }
  /* The load screen's card (full), or Home's and Start's short list (headlines only). */
  function loadStepsHtml(n, short) {
    var steps = loadSteps(n);
    if (!steps.length) return '';
    var trailer = trailerHasWood();
    if (short) {
      return '<div class="rd-box load-steps load-steps--short" data-load-steps="' + n + '">' +
        '<p class="rd-label" style="margin:0 0 4px">At the barn</p>' +
        '<ol class="rd-steps">' + steps.map(function (st) {
          return '<li data-load-step="' + st.mode + ':' + st.source + '"><strong>' + esc(st.headline) + '</strong>' +
            (st.who && st.who.length === 1 && st.who[0] ? ' <span class="small">(' + esc(st.who[0]) + ')</span>' : '') + '</li>';
        }).join('') + '</ol></div>';
    }
    return '<div class="card load-steps" id="loadSteps" data-load-steps="' + n + '"' +
      (trailer ? ' data-trailer="1"' : '') + '>' +
      '<div class="card-head"><h2 class="h" style="margin:0">Where and how much</h2>' +
        (trailer ? '<span class="pill pill--warn">TRAILER HAS WOOD</span>' : '') + '</div>' +
      steps.map(function (st) {
        return '<div class="load-step load-step--' + st.mode.toLowerCase() + '" data-load-step="' + st.mode + ':' + st.source + '"' +
          (st.pieces ? ' data-load-pieces="' + st.pieces + '"' : '') + '>' +
          '<p class="load-step-head"><span class="load-step-n">' + st.n + '</span> <strong>' + esc(st.headline) + '</strong></p>' +
          '<p class="small load-step-detail">' + esc(st.detail) + '</p></div>';
      }).join('') +
      '</div>';
  }

  Screens.loadwood = function (idParam, extra) {
    var n = Math.min(Math.max(1, parseInt(idParam, 10) || activeLoad()), loadCount());
    var st = loadState(n);
    var lit = woodNorm(st.woodPrev) || loadApprovedWood(n);
    var big = function (w, label) {
      var jr = juniorCountIn(n, w);
      return btn(label + (jr ? '<br><span class="small">Junior = ' + jr + ' pieces</span>' : ''), 'load-wood',
        w === lit ? 'btn--primary rd-main' : 'btn--ghost rd-quiet', { id: n, v: w, then: extra || '' });
    };
    return {
      title: loadLabel(n),
      showBack: true,
      rd: true,
      html: rdPage('', [
        '<p class="rd-kicker">' + esc(loadLabel(n)) + '</p>',
        '<h1 class="rd-h1">Which wood is on the truck?</h1>',
        '<p class="rd-sub">Tap the wood you loaded. Every customer on this load gets it.</p>',
        '<div class="rd-wood-choice" data-load-wood-choice="' + n + '">' +
          big('NORMAL', 'NORMAL WOOD') + big('MEXICAN', 'SECONDARY WOOD') +
        '</div>',
        woodCallHtml()
      ]),
      actionbar: ''
    };
  };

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
    /* WHICH WOOD FIRST (wood-at-barn-1): one question, its own screen, before the load. */
    if (loadWoodDue(n) && !st.truckFullOpen) return Screens.loadwood(String(n));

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
                  /* A fill-my-space line has no pieces to load: its count is an estimate. A package line has no
                     piece number at the barn either (owner 2026-10-24 10:05 PM: "we're just loading in as many as
                     possible"); its pieces are matched to the photo at the door. A custom order's pieces are its order. */
                  var per = l.fillMySpace ? 0 : (l.package === 'CUSTOM' ? (Number(l.customPieces) || 0) : 0);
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
          /* EVERY CUSTOMER BY NAME (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: load 1 showed its second
             customer as "42 Invented Quail Hollow Ln" only). The night before already lists every customer by name
             (Prepare), so the barn does too, with the address under it. */
          var heading = s.name || s.address || 'Customer';
          return '<li class="card" style="margin-bottom:10px">' +
            '<div class="card-head"><h3>' + (i + 1) + '. ' + esc(heading) +
              '</h3>' + doneBadge +
              (leftSet[s.sharedStopId] ? '<span class="pill pill--warn">STAYS AT THE BARN</span>' : '') +
            '</div>' +
            (s.name && s.address ? '<div class="small muted">' + esc(s.address) + '</div>' : '') +
            (s.seniorDelivery ? '<div class="small" data-senior-load="' + esc(String(s.seniorDelivery.load || '')) + '"><strong>' +
              esc(seniorWords(s)) + '</strong></div>' : '') +
            lineHtml + promise +
            (s.service ? '<div class="small muted">' + esc(String(s.service).toLowerCase()) + '</div>' : '') +
          '</li>';
        }).join('') + '</ul>'
      : '<div class="note">No customers on this load.</div>';

    var timings =
      '<dl class="kvlist">' +
        '<div class="kv"><dt>Customers</dt><dd>' + stops.length +
          (delivered ? ' (' + delivered + ' delivered)' : '') + '</dd></div>' +
        (fullReported || (barnEventFor(n) && barnEventFor(n).count === 'NO_COUNT') ? '' :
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
            'Load ' + (n + 1) + ' of ' + total + ' has ' + stopsInLoad(n + 1).length +
            ' more customer' + (stopsInLoad(n + 1).length === 1 ? '' : 's') + '. It is part of the day, not an extra trip.</div>';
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
      ? loadCountTarget(n, bev) : null;
    var counted = barnCountTotal(n);
    var bc = loadState(n).barnCount || { loads: [], adj: 0 };
    var countHtml = '';
    if (bev && bev.count === 'NO_COUNT') {
      /* ONE INSTRUCTION, NOT TWO (driver-walkthrough-fixes-1: "NO COUNT. FILL THE TRUCK." sat beside "Pieces to load
         280"). The pieces are what the customers on it need; filling the truck covers them. */
      var seniorsHere = stops.filter(function (x) { return x.status === 'PENDING' && x.seniorDelivery; });
      countHtml = '<div class="note note--info" data-no-count="' + n + '"><strong>NO COUNT. FILL THE TRUCK.</strong><br>' +
        (seniorsHere.length ? '<strong>Except the Senior' + (seniorsHere.length > 1 ? 's' : '') + ': count ' +
          esc(seniorsHere.map(function (x) { return String(seniorPiecesOf(x) || ''); }).filter(Boolean).join(' + ') || 'them') +
          ' from the SENIOR pile.</strong><br>' : '') +
        (pieces ? 'The customers on this load need about ' + esc(String(pieces)) + ' pieces, so a full truck is enough. ' : '') +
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
      /* A COUNT FAR OVER THE TARGET IS A MISCOUNT UNTIL SAID OTHERWISE (driver-walkthrough-fixes-1: 5,251 of 221 read
         "COUNT REACHED. LOAD READY."). Over about 120% it is never "reached"; LOAD READY asks first. */
      var over = countTarget !== null && barnOverCount(counted, countTarget);
      var reached = countTarget !== null && counted >= countTarget && !over;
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
              ? '<div class="note ' + (reached ? 'note--ok' : 'note--warn') + '" data-count-state="' +
                  (reached ? 'reached' : (over ? 'over' : 'short')) + '"><strong>' +
                  (reached ? 'COUNT REACHED. LOAD READY.' : 'Counted ' + counted + ' of ' + countTarget + '.') +
                  '</strong>' + (reached ? '' : (over ? ' That is far over the target. Check the count.'
                    : ' Short by ' + (countTarget - counted) + '.')) + '</div>'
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
          var label = x.name || x.address || 'Customer';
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
        return esc(x.name || x.address || 'Customer');
      });
      fitHtml = '<div class="note note--warn" id="truckFullReported"><strong>TRUCK IS FULL — REPORTED.</strong><br>' +
        (leftNames.length ? 'Stays at the barn: ' + leftNames.join(', ') + '.<br>' : '') +
        'Load everything else. HSF sends your updated route as soon as there is signal.</div>';
      countHtml = '';
    }

    var readyLabel = !bev ? 'CONFIRM THIS LOAD IS ON THE TRUCK'
      : (!fullReported && countTarget !== null && (counted < countTarget || barnOverCount(counted, countTarget))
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
        (loadConfirmed(n) ? '' : loadStepsHtml(n)) +
        loadWoodLineHtml(n) +
        fitHtml +
        countHtml +
        '<div class="card"><h2 class="h">This load</h2>' + timings + '</div>' +
        '<h2 class="h">What goes on the truck</h2>' +
        manifest +
        truckFullHtml +
        /* The way in is quiet on purpose: most loads fit, and LOAD READY stays
           the one obvious next action. */
        (!loadConfirmed(n) && !st.truckFullOpen && !fullReported && hasSharedRoute()
          ? btn('Truck is full', 'truck-full-open', 'btn--ghost', { id: n }) : '') +
        nextNote +
        (loadConfirmed(n) ? extraWoodHtml(n) : '') +
        /* driver-undo-1: LOAD READY can be taken back until GO. */
        (loadConfirmed(n) && !st.leftBarnAt
          ? '<div data-undo="LOAD_CONFIRMED">' + rdTextBtn('Not ready yet? Fix the count', 'load-reopen', { id: n }) + '</div>' : '') +
        /* GO is the one way on from a loaded truck at the barn (driver-walkthrough-fixes-1); after it, the route. */
        (loadConfirmed(n) && st.leftBarnAt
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

  /* GO LANDS ON THE NEXT STOP (driver-walkthrough-fixes-1: it landed on the stop list, with two red buttons). The
     stop opens on its arrival-time text, exactly as "Go to <name>" does. */
  function goToNextStop() {
    var nx = nextPendingStop();
    if (nx && !reloadDue()) Actions['rd-go']({ id: nx.id });
    else go('home');
  }

  /* About 120% of the target (driver-walkthrough-fixes-1): above it a barn count is checked before LOAD READY. */
  var BARN_OVERCOUNT = 1.2;
  function barnOverCount(counted, target) {
    return Number(target) > 0 && Number(counted) > Math.ceil(Number(target) * BARN_OVERCOUNT);
  }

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
          : 'Only if you loaded extra on purpose. If not, skip it: the app already knows about cancellations.') +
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
  /* A BREAK BEFORE THIS LOAD (schedule-calendar-1): a driver with two windows ("tryouts 12 to 2:30") comes back
     after his break for the next load. From the approved route; null on every ordinary day. */
  function breakBefore(n) {
    var list = routeShape().breaks;
    if (!list || !list.length) return null;
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].before_load) === Number(n)) return list[i];
    }
    return null;
  }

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
    var target = Number(loadCountTarget(activeLoad(), e));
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
        /* The NAME always (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: later customers were only an
           address); the order details still open when the stop becomes the current one. */
        var sub = privateFuture
          ? (s.address || 'Address on file')
          : [tripWords(s), pkgLabel(s), s.service, dueWords(s)]
              .filter(Boolean).join(' · ');
        if (privateFuture && tripWords(s)) sub = tripWords(s) + ' · ' + sub;
        var badge = s.status === 'COMPLETE' ? '<span class="pill pill--ok">Done</span>'
          : (s.status === 'SKIPPED' ? '<span class="pill pill--warn">Moved on</span>'
          : (s.status === 'CANCELED' ? '<span class="pill pill--danger">Canceled</span>'
          : (officeAddedUnseen(s) ? '<span class="pill pill--brand" data-office-added-row="' + esc(s.id) + '">NEW · added by the office</span>'
          : (isNext ? '<span class="pill pill--brand">Next</span>' : ''))));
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
                  (breakBefore(band)
                    ? '<p class="small" data-break-until="' + esc(breakBefore(band).until) + '"><strong>Break until ' + esc(breakBefore(band).until) + '.</strong> ' +
                        'Be back at the barn by then for load ' + band + '.</p>' : '') +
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
                        ? ' <strong>COUNT FINAL LOAD' + (Number(be.count_target_pieces) > 0 ? ': ' + loadCountTarget(band, be) + ' pieces' : '') + '.</strong>'
                        : ' <strong>NO COUNT: fill the truck.</strong>';
                    })() + '</p>' +
                  /* One red button on the list: the next customer (the bar). The reload is a quiet one here. */
                  btn(loadConfirmed(band) ? 'Open load ' + band : 'Reload: load ' + band,
                    allDoneBefore ? 'load-returned' : 'goto-load',
                    'btn--ghost btn--sm', { id: allDoneBefore ? lastBand : band }) +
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
            esc(s.name || s.address || 'Unnamed stop') + '</span>' +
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
        /* move-stop-1: stops the office moved away, and stops it added, said above the list. */
        officeNoticesHtml() +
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
    /* ONE PART OF AN ORDER THE OPERATOR SPLIT ACROSS DRIVERS (split-order-1): "Part 1 of 2"; he sees only his part. */
    if (v && v.split && v.count > 1 && v.index) return 'Part ' + v.index + ' of ' + v.count;
    return v && v.count > 1 && v.index ? 'Trip ' + v.index + ' of ' + v.count : '';
  }
  function isSplitPart(s) { return !!(s && s.visit && s.visit.split); }
  /* Who collects a split order, by first name ("Sawyer"), or a plain phrase when the phone was not told. */
  function splitCollector(s) { return (s && s.visit && s.visit.collectorFirstName) || 'the other driver'; }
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
    if (isSplitPart(s)) return 'NO PAYMENT AT THIS STOP — collected by ' + splitCollector(s);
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

  /* THE PHOTO MATCH APPLIES where the package has an official volume photo that decides it (Sophomore, Junior, a
     Senior's three Junior sections, a mixed order's first standard package). A Freshman is decided by its exact
     count and a custom order by the customer, so neither has the page. */
  function photoMatchApplies(s) {
    if (!s || s.pkg === 'CUSTOM') return false;
    var pkgs = stopPhotoPackages(s);
    var meta = SOP.PACKAGE_META[pkgs.length ? pkgs[0] : s.pkg];
    return !!(meta && meta.visualGate);
  }

  /* THE REFERRAL QUESTION ONLY FOR A CUSTOMER WHO REVIEWED (owner walkthrough round 2, 2026-10-22; his latest word,
     reversing the morning's "only non-reviewers"): they scanned the code, already had a review, or have one on file.
     Asked at the door after the review, on the last trip; he records only Yes or No. No review, no referral QUESTION;
     referral-any-1 (owner 2026-10-31) lets him record one he asked anyway (rdReferralAskedNow). */
  function rdReferralApplies(s) {
    if (!s || !s.flow || !s.result) return false;
    if (s.flow.referralAnswer) return true;
    if (laterTripFollows(s)) return false;
    return rdCustomerReviewed(s);
  }
  /* Has this customer left HSF a review (the review step says they scanned the code or already had one, or one is
     on file)? Owner round 2, 2026-10-22: only then is there a referral ask and a referral text. */
  function rdCustomerReviewed(s) {
    var r = s.result || {};
    return r.reviewDetail === 'SCANNED' || r.reviewOutcome === 'ALREADY REVIEWED' || rdKnownReviewed(s);
  }

  function stepSequence(s) {
    /* THE PAGES OF A DELIVERY. driver-redesign-1 (2026-10-18) made them one thing at a time; driver-parity-1
       (owner 2026-10-20: "concepts and progressions from the old app must still be there") puts back every old
       step that is a customer promise or produces a record, in the same style:
         drive there, which starts with the arrival-time text (ETA_SENT) and the promise-at-risk call;
         at the door, knock and say who you are; the agenda; the moisture test; placement; stack and count;
         the photo match; clean up and the completion photo; show the customer the result; payment, or "no
         payment this trip"; the review on the last trip (with the review link when they want it texted);
         then pull away, the thank-you text and FINISH THE STOP (the COMPLETE update).
       The not-home path keeps its own pages and gets the photo match and the photo page too. What stays folded:
       "read the card" (its notes are on Drive there), "Customer here?" (the door page answers it), and "Pull
       away" (the first half of the last page). A stop that comes back from an older build lands on the page
       holding its step (rdNormalizeStep). */
    var seq = ['navigate'];
    /* wood-early-1: "Which wood are you stacking?" right after parking, before the door and before any count. */
    if (woodDoorApplies(s)) seq.push('wood');
    var match = photoMatchApplies(s) ? ['photomatch'] : [];
    if (s.flow.present === false) {
      seq = seq.concat(['absent', 'count'], match, ['photo', 'video']);
    } else {
      seq = seq.concat(['door', 'agenda', 'moisture', 'placement', 'count'], match, ['photo', 'final']);
    }
    /* A FREE DELIVERY HAS NO PAYMENT STEP AT ALL (5.0H.79): no method to choose, no gate demanding one, no
       UNPAID, nothing recorded about a payment that was never owed. What it has instead is one page saying so
       (design D10), which records nothing. */
    /* EXTRA WORK BY THE HOUR (extra-work-hourly-1): timed on its own page, right before payment, so the amount on the
       payment page already carries it and the stop cannot reach the end without it. */
    if (stopExtraWork(s)) seq.push('extrawork');
    seq.push(paymentDue(s) ? 'payment' : 'nopay');
    /* THE REVIEW IS ASKED ON THE LAST TRIP ONLY (release-c-1, owner 2026-10-16). */
    if (!laterTripFollows(s)) seq.push('review');
    /* REFERRALS (owner 2026-10-20) are asked inside the review step and texted on the last page
       (driver-walkthrough-fixes-1), so the number of pages is known before the stop starts. */
    seq.push('complete');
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
    else if (from === 'video') {
      /* The wood is down when the video is being made: he lands on what comes after the count (payment), or on the
         count if it was never confirmed. */
      var countOk = !!(s.flow.checks.delivered && s.flow.checks.neat) && countSatisfied(s) && (s.pkg !== 'CUSTOM' || s.flow.customFinal);
      /* driver-parity-1: the photo was taken before the video, so he lands on showing the customer the result. */
      land = !countOk ? 'count' : (photoMatchApplies(s) && !visualSatisfied(s)) ? 'photomatch'
        : (s.flow.checks.photo && s.flow.checks.cleanup) ? 'final' : 'photo';
    }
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


  /* Persistent quick tools for every active stop: the package photo, the
     review QR, and the operator — one tap away without cluttering the task. */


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
      ['Placement / access', stopPlacementNow(s).text || 'None entered'],
      ['Notes', stopNotesNow(s).text || '—'],
      ['Amount due', !paymentDue(s) ? noPayWords(s)
        : (isFillStop(s) && !customCountFinal(s) && !s.agreedPrice ? 'Final price: TBD — set by the actual count'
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
    /* driver-redesign-1: Back is in the header (it steps to the page before); the bar holds the one button. */
    var d = { id: s.id };
    if (extra) Object.keys(extra).forEach(function (k) { d[k] = extra[k]; });
    return btn(label, act || 'step-next', 'btn--primary rd-main', d, disabled);
  }

  /* Gate for leaving each step. Data is never erased by movement; gates only
     decide whether CONTINUE is enabled. */
  function stepGate(s) {
    var f = s.flow;
    /* A STEP HE SKIPPED, WITH WHY (live-dispatch-1): never stuck on a screen; the skip is recorded for HSF. */
    if (f.skipped && f.skipped[f.step]) return { ok: true };
    /* The office is in touch with this customer: no arrival text is owed (live-dispatch-1). */
    if (f.step === 'navigate' && s.officeContact) return { ok: true };
    switch (f.step) {
      case 'navigate': return {
        ok: !!f.etaTextSent,
        why: 'Read the arrival time in Maps/Waze, send the ETA text, confirm it sent'
      };
      case 'parked': return { ok: f.parked };
      case 'card': return { ok: f.cardReviewed && f.enoughWood, why: 'Confirm the card and enough wood' };
      case 'presentQ': return { ok: f.present !== null, why: 'Answer whether the customer is here' };
      /* At the door (driver-parity-1): knocked, said who he is, and the customer answered. */
      case 'door': return { ok: f.present === true, why: 'Knock and say who you are' };
      case 'wood': return { ok: !!woodNorm(f.woodDoor), why: 'Tap the wood you are stacking' };
      case 'nopay': return { ok: true };
      case 'extrawork': return { ok: !extraWorkNeedsTime(s),
        why: extraTimerRunning(s) ? 'Stop the timer when the extra work is done.' : 'Time the extra work, or type the minutes.' };
      case 'absent': return {
        ok: f.infoSufficient === true && (f.expectedAbsence === true || f.absentTextSent),
        why: 'Finish the absent-customer decision'
      };
      /* The agenda said out loud, all five points, is its own step at the door (release-c-1); placement follows. */
      case 'agenda': return { ok: !!f.checks.agenda || f.agendaSaid === 'YES' || f.agendaSaid === 'NO', why: 'Say whether you said the agenda' };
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
      /* The after photo, with the cleanup said first (driver-parity-1). */
      case 'photo': return { ok: !!f.checks.photo && !!f.checks.cleanup, why: !f.checks.cleanup ? 'Clean up first' : 'Take the stack photo first' };
      case 'final': return { ok: !!f.checks.shown, why: 'Show the customer the finished result' };
      /* Not home: the video to the customer AND the completion photo (the proof of the delivery). */
      case 'video': return {
        ok: SOP.VIDEO_STEPS.every(function (v) { return !!f.videoChecks[v.id]; }) && f.videoSent && !!f.checks.photo,
        why: 'Finish and send the video'
      };
      case 'payment': {
        var r = s.result;
        /* CASH NEEDS THE AMOUNT (driver-walkthrough-fixes-1, the Bollingham null amount): "I have the $X" (or the amount
           typed) before the stop can go on. A cash payment with no amount reached the books as "amount not seen". */
        var cashNoAmt = cashAmountMissing(s);
        var zelleOff = r.payMethod === 'ZELLE' && (!zelleRecipient() || !r.zelleNameConfirmed);
        /* split-pay-1: two ways go on only when they add up to what is owed plus the tip. */
        var splitBad = r.payMethod === 'SPLIT' && !splitOf(s).ok;
        var ok = !!r.payMethod && !zelleOff && !cashNoAmt && !splitBad;
        var whyPay = !r.payMethod ? 'Pick how ' + rdFirst(s) + ' paid.'
          : splitBad ? splitWhy(s)
          : zelleOff ? (!zelleRecipient() ? 'Zelle is not set up on this phone. Pick another way.'
             : 'Tick that ' + rdFirst(s) + ' saw it go to ' + ZELLE_BUSINESS_NAME + '.')
          : cashNoAmt ? 'Tap “I have the $' + money(fromCents(stopDueCents(s))) + '” first, or type the amount.'
          : '';
        return { ok: ok, why: whyPay };
      }
      case 'review': {
        var rr = s.result;
        /* Never blocks beyond recording what actually happened. v4.6: ASKED
           also needs the follow-up answer — skipping it silently dropped the
           review link from the thank-you text for customers who wanted it. */
        /* driver-parity-1: back to the old rule. ASKED waits for what happened next (the review link goes into the
           thank-you text when they want it texted), and NOT ASKED waits for the reason, which the owner reads. */
        var okR = !!rr.reviewOutcome &&
          !(rr.reviewOutcome === 'NOT ASKED' && !String(rr.issue || '').trim()) &&
          !(rr.reviewOutcome === 'ASKED' && !rr.reviewDetail);
        var whyR = rr.reviewOutcome === 'NOT ASKED' ? 'A reason is required'
          : (rr.reviewOutcome === 'ASKED' && !rr.reviewDetail) ? 'Pick what happened after you asked'
          : 'Handle the review';
        /* ...and, when they reviewed, the referral answer (driver-walkthrough-fixes-1). */
        if (okR && rdReferralAskNow(s)) { okR = false; whyR = 'Ask about referring friends: Yes or No'; }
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
      tripWords(s) ? [isSplitPart(s) ? 'Split order' : 'Trip', tripWords(s)] : null,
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
      extraWorkNoteHtml(s) + notesNotesHtml(s) + rdPhotosHtml(s, 'card') +
      '<button type="button" class="btn btn--ghost btn--sm zoom-order-btn" data-zoom-order="' + esc(s.id) + '">Show full screen</button>' +
    '</div>';
  }

  /* The Amount due row, said one way wherever it is shown (the card and the full-screen order). */
  function amountDueWords(s, overridden) {
    var dueC = stopDueCents(s);
    return !paymentDue(s)
      ? noPayWords(s)
      : (isFillStop(s) && !customCountFinal(s) && !s.agreedPrice
        ? 'Final price: TBD — set by the actual count'
        : (dueC ? '$' + money(fromCents(dueC)) + (overridden ? ' (order total override)' : '') +
              (stopSurchargeCents(s) > 0 && dueC > stopSurchargeCents(s) ? ' (includes the $' + money(fromCents(stopSurchargeCents(s))) + ' delivery fee)' : '')
              : (s.pkg === 'CUSTOM' ? 'Priced from the count on site' : 'Not set')));
  }

  function customerCardHtml(s) {
    var dueC = stopDueCents(s);
    var overridden = String(s.amountDue || '').trim() &&
      stopStdPriceCents(s) !== null && toCents(parseMoney(s.amountDue)) !== stopStdPriceCents(s) + stopSurchargeCents(s);
    /* driver-fixes-2: an accepted delivery fee is part of the approved total, not an "order total override". */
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
      ['Review', laterTripFollows(s) ? (isSplitPart(s) ? 'Asked by ' + splitCollector(s) : 'On the last trip') : (s.reviewStatus === 'ASK' ? 'ASK FOR REVIEW' : (s.reviewStatus === 'ALREADY' ? 'ALREADY REVIEWED' : '—'))],
      ['Expected home', s.expectedHome || '—'],
      ['Payment if known', s.payMethodKnown || '—'],
      ['Window', s.windowPart || '—'],
      ['Time commitment', s.timeCommit || '—']
    ];
    return '<div class="card">' +
      '<div class="card-head"><h3>' + esc(s.name || 'Unnamed stop') + '</h3>' +
        '<span class="pill ' + (s.service === 'DUMPED' ? 'pill--warn' : 'pill--out') + '">' + esc(s.service) + '</span></div>' +
      /* review-status-1: the same line as the stop page, by the name. */
      rdReviewLineHtml(s) +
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
            '<strong>' + esc(tripWords(s).toUpperCase()) + '.</strong> ' + (isSplitPart(s)
              ? 'This order is split between drivers. Bring ' + esc(pkgLabel(s)) + ' to this stop'
              : 'This order is more than your truck carries at once. Bring ' + esc(pkgLabel(s)) + ' on this trip') +
            (s.visit.orderItemsSummary ? ' (the whole order is ' + esc(s.visit.orderItemsSummary) + ')' : '') + '.</div>'
        : '') +
      (!paymentDue(s)
        ? (isEarlierTrip(s)
          ? '<div class="note note--ok" data-pay-later="1" style="margin-top:8px">' +
              '<strong>' + esc(noPayWords(s)) + '.</strong> Do not collect anything now. ' +
              'There is no payment step on this ' + (isSplitPart(s) ? 'stop' : 'trip') + '.</div>'
          : '<div class="note note--ok" style="margin-top:8px">' +
              '<strong>NO PAYMENT DUE.</strong> Do not collect anything. ' +
              'There is no payment step on this stop.</div>')
        : '') +
      '<dl class="kvlist">' + rows.map(function (r) {
        return '<div class="kv"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
      }).join('') + '</dl>' +
      notesNotesHtml(s) + rdPhotosHtml(s, 'card') +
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

  /* WHY DID THAT DRIVE TAKE SO LONG? (on-time-1). Parking here came GAP_ASK_OVER minutes or more after finishing the stop
     before plus the planned drive between them (the approved route's frozen times): the stop asks once, one tap. Only
     when the stop before was finished on this phone today, on the same truckload (a reload in between is the barn, not
     the road), and the plan has both times. Never in Practice. */
  var GAP_ASK_OVER = 20;
  function noteDriveGap(s) {
    if (!s || s.flow.gapAsk || practiceState.active) return;
    var pa = s.plannedArriveMin;
    if (pa === null || pa === undefined || !isFinite(Number(pa))) return;
    var now = Date.now(), prev = null;
    shift.stops.forEach(function (o) {
      var c = o && o !== s && o.result && Number(o.result.completedAt);
      if (!c || c > now || bizDayOf(c) !== bizDayOf(now)) return;
      if (!prev || c > Number(prev.result.completedAt)) prev = o;
    });
    if (!prev || (prev.loadIndex || 1) !== (s.loadIndex || 1)) return;
    var pl = prev.plannedLeaveMin;
    if (pl === null || pl === undefined || !isFinite(Number(pl)) || Number(pa) < Number(pl)) return;
    var planned = Number(pa) - Number(pl);
    var actual = Math.round((now - Number(prev.result.completedAt)) / 60000);
    if (actual - planned >= GAP_ASK_OVER) s.flow.gapAsk = { actual: actual, planned: planned, from: prev.id };
  }
  var GAP_WHY = [['TRAFFIC', 'Traffic'], ['GAS', 'Gas'], ['FOOD', 'Food'], ['WRONG_TURN', 'Wrong turn'],
    ['CUSTOMER_ISSUE', 'Customer issue'], ['OTHER', 'Other']];
  function gapAskHtml(s) {
    var g = s && s.flow && s.flow.gapAsk;
    if (!g || s.flow.gapReason || s.status !== 'PENDING') return '';
    return '<div class="rd-gapq" data-gap-ask="' + esc(String(g.actual - g.planned)) + '">' +
      '<p class="rd-strong">That drive took ' + esc(String(g.actual - g.planned)) + ' min longer than planned. Why?</p>' +
      '<div class="rd-gap-grid">' + GAP_WHY.map(function (w) {
        return btn(w[1], 'gap-why', 'btn--ghost rd-gap-opt', { id: s.id, v: w[0] });
      }).join('') + '</div></div>';
  }

  Screens.stop = function (id) {
    var s = getStop(id);
    if (!s) return notFound();
    /* "NEW STOP added by the office" ends when he opens it (move-stop-1). */
    if (officeAddedUnseen(s)) markOfficeAddedSeen(s);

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

    /* A stop saved on an older build lands on the page that now holds its step. */
    rdNormalizeStep(s);
    stepFarSync(s);

    var body = '';
    switch (s.flow.step) {
      case 'navigate': body = renderStepNavigate(s); break;
      case 'nopay': body = rdNoPayPage(s); break;
      case 'absent': body = renderAbsent(s); break;
      case 'wood': body = rdWoodDoorPage(s); break;
      case 'door': body = rdDoorPage(s); break;
      case 'agenda': body = rdAgendaPage(s); break;
      case 'placement': body = rdPlacementPage(s); break;
      case 'moisture': body = rdMoisturePage(s); break;
      case 'count': body = rdCountPage(s); break;
      case 'photomatch': body = rdPhotoMatchPage(s); break;
      case 'photo': body = rdPhotoPage(s); break;
      case 'final': body = rdFinalPage(s); break;
      case 'video': body = renderStepVideo(s); break;
      case 'extrawork': body = rdExtraWorkPage(s); break;
      case 'payment': body = rdPaymentPage(s); break;
      case 'review': body = rdReviewPage(s); break;
      case 'complete': body = rdCompletePage(s); break;
      default: body = renderStepNavigate(s);
    }

    /* The order looked at the night before is read only (release-c-1): no progress bar to jump into, no tools. */
    if (body.readOnly) return { title: s.name || 'Stop', showBack: true, html: body.html, actionbar: body.actionbar || '' };
    /* ONE PAGE (driver-redesign-1). No step tabs and no tool row above the step: the step says "Step 2 of 6",
       the header's Back goes to the page before, and the tools (the order to show, a change of order, photos
       and codes, the owner's number) are on Help. The not-home pages keep their own heading and panel. */
    var seq = stepSequence(s);
    var idx = seq.indexOf(s.flow.step);
    var oldPage = !RD_PAGE_STEPS[s.flow.step] || s.flow.step === 'absent' || s.flow.step === 'video';
    return {
      title: s.name || 'Stop',
      showBack: true,
      rd: true,
      back: idx > 0 && s.status === 'PENDING' ? { act: 'step-back', id: s.id } : null,
      /* SHOW CUSTOMER on every page of a stop (owner 2026-10-20): photos and codes, one tap away. */
      /* driver-undo-1: the customer's number, Call and Text share the Show customer row (none on payment, as before). */
      html: rdContactStripHtml(s, s.flow.step !== 'payment') +
        (oldPage ? stepLabelHtml(s) : '') +
        doorReadyHtml(s) + gapAskHtml(s) +
        driftHtml + reopenedHtml + changedFromNote(s) + correctionPendingNote(s) + body.html +
        /* live-dispatch-1: the Junior goal, "Customer canceled or refused" and the one quiet skip, UNDER the page, so the
           page's own words and buttons stay where a driver expects them (the first screen is unchanged). */
        (s.status === 'PENDING' ? '<div class="rd-extras" data-rd-extras="1">' +
          (s.flow.step !== 'navigate' ? rdUndoParkedHtml(s) : '') + rdGoalHtml(s) + rdSkipHtml(s) + rdDoorCancelHtml(s) +
          /* driver-undo-1: the whole customer card, under every page of an open stop. */
          rdContactCardHtml(s) + '</div>' : ''),
      noLiveLine: !!body.noLiveLine,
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

    /* D5: first the arrival-time text (driver-parity-1: the old gate is back, as the first half of the page),
       then drive there and "I'm parked". A stop already parked (an older build) is past it. */
    if (s.status === 'PENDING' && !s.reopened && !s.flow.etaTextSent && !s.flow.parked) return rdEtaPage(s);
    return rdArrivePage(s);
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










  /* Completion photo: taken in the normal Camera app, texted to the
     Operator. Sending can stay PENDING with no signal - the route continues
     and a persistent reminder follows the stop until confirmed sent.

     NOT-HOME AND UNATTENDED DELIVERIES ONLY (driver-redesign-1, owner via coordinator 2026-10-18). With the
     customer home, the customer saw the wood go down and the photo is no longer asked. With nobody home, the
     photo of the stacked wood is HSF's proof of the delivery, so the absent branch still requires it (the video
     page draws this and its gate waits for it). */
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
      /* price-photo-1: one saving to HSF by itself is not his to send. */
      var st = stackPhotoStatus(s);
      return s.flow.checks.photo && !s.flow.photoSent && s.status !== 'CANCELED' && st !== 'SAVING' && st !== 'SAVED';
    });
  }

  function pendingPhotoNoteHtml() {
    var list = pendingPhotoStops();
    if (!list.length) return '';
    return '<div class="note note--danger"><strong>PHOTO PENDING SEND</strong> for ' +
      list.map(function (s) { return esc(s.name || 'a stop'); }).join(', ') +
      ' — text it to the Operator at ' + esc(settings.operatorPhone || '(404) 555-0188') + ' when you have signal.</div>';
  }



  function renderStepVideo(s) {
    var f = s.flow;
    return {
      html:
        '<p class="sub">Aim for 30 to 60 seconds. Speak naturally. This is not a script-reading exercise.</p>' +
        SOP.VIDEO_STEPS.map(function (v) {
          return checkRow(v.id, v.text, !!f.videoChecks[v.id], 'flow-video-check', { data: { id: s.id } });
        }).join('') +
        '<div class="note note--info" style="margin-top:12px">After sending the video, ask one plain question:<br><strong>“' +
          esc(SOP.MESSAGES.reviewRequestVideo) + '”</strong></div>' +
        checkRow('videoSent', 'TAP TO CONFIRM: I sent the video to the customer', f.videoSent, 'flow-absent-check', { data: { id: s.id }, needsNet: true }) +
        /* Nobody saw the wood go down: the photo of the stacked wood is the proof, and it is still required here. It is
           taken on the page before (driver-parity-1); a stop that came from an older build still asks it here. */
        (f.checks.photo ? '' : photoBlockHtml(s)),
      actionbar: rdMain('Done, next', rdNextAct(s), { id: s.id }, !stepGate(s).ok,
        !f.checks.photo && f.videoSent ? 'Take the completion photo first.' : 'Finish and send the video first.')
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
    return oneCounterHtml({
      key: d.scope + '-' + d.id + '-' + d.sec, scope: d.scope, value: total, target: opts.target || 0,
      label: 'Pieces counted', adjAct: 'load-adj', data: d,
      inputAttrs: ' data-countset="1" data-scope="' + esc(d.scope) + '" data-id="' + esc(d.id) + '" data-sec="' + d.sec + '"',
      loadId: inputId, loadAct: 'load-add', loadData: { scope: d.scope, id: d.id, sec: d.sec, input: inputId },
      loadAttrs: ' data-loaddraft="' + esc(inputId) + '" value="' + esc(loadDraft(inputId)) + '"',
      loads: arr,
      extra: (arr.length || adj) ? '<div class="rd-two" style="margin-top:8px">' +
          (arr.length ? rdTextBtn('Take off the last wheelbarrow', 'load-undo', d) : '') +
          rdTextBtn('Start the count over', 'load-reset', d) + '</div>' : ''
    });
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

  /* THE PRICE OF A PACKAGE FROM THE STOP'S OWN STANDARDS (price-change-1, 2026-11-09). Every caller at the door passes
     stdPk(s), the revision HSF stamped on the stop, but this read the phone's own Settings list and ignored it, so an
     upgrade at the door was quoted at whatever the phone was installed with ($295 for a Junior on every phone after the
     $345 list) while HSF priced the same change from the stop. `pk` wins when given; Settings only without one. */
  function pkgPriceCents(k, pk) {
    if (k === 'SENIOR') return seniorPriceCentsNow(pk);
    var p = (pk && pk[k]) || settings.packages[k];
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
    /* ONE STACK, ONE COUNTER, AT THE REAL TOTAL (move-stop-1; Pagett, Sunday 11/22: 111 + 55 counted as a Senior's
       sections, switched to Custom, the counter showed 166 while the price counted 221). Every section's pieces go into
       section 0 before the package changes (stopTotalPieces still reads every old section here), the other sections,
       their unsaved counts and wheelbarrow loads are cleared, and the stop becomes one Custom line, so it is one
       section and the counter opens at what is really stacked. */
    var foldedPieces = c.newPkg === 'CUSTOM' && s.pkg !== 'CUSTOM' ? stopTotalPieces(s) : null;
    s.pkg = c.newPkg;
    s.service = c.newService || s.service;
    if (foldedPieces !== null) {
      s.flow.loads = foldedPieces > 0 ? { 0: [foldedPieces] } : {};
      s.flow.adj = {};
      s.flow.countDraft = {};
      s.flow.rdLoads = {};
      s.items = [{ package: 'CUSTOM', quantity: 1, customPieces: foldedPieces > 0 ? foldedPieces : null, seq: 1, done: 0 }];
    }
    if (c.newPkg === 'CUSTOM') {
      s.customDesc = 'Custom order (changed at delivery)';
      s.amountDue = '';                                  // smooth formula prices the final count
      /* wood-early-1 (owner 2026-10-26): a package changed to custom at the door is priced by the count, so the
         count is final only with "Customer said stop", and that asks the wood (pre-selected from the door answer)
         before any total. A stop already past its count goes back to the counter, the pieces kept. */
      s.flow.customFinal = false;
      s.flow.woodAsk = false;
      s.flow.woodChosen = false;
      var seqC = stepSequence(s);
      var ci = seqC.indexOf('count');
      if (ci !== -1 && seqC.indexOf(s.flow.step) > ci) s.flow.step = 'count';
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
    /* HSF HEARS THE SWITCH (move-stop-1; Pagett 11/22: it never did, so it booked the old order's price). */
    if (changedToCustomAtDoor(s)) {
      sharedMirror('ORDER_CHANGE', s, {
        type: c.type || 'CUSTOM', from: c.original.pkg || '', to: 'CUSTOM',
        custom_at_door: true, pieces_so_far: stopTotalPieces(s),
        affects_money: true, affects_logistics: false,
        message: 'Changed to Custom at the door (was ' + fromLabel + '): priced by the final count'
      });
    }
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

  /* CUSTOMER CANCELED OR REFUSED AT THE DOOR (live-dispatch-1, production 11/7: Dan canceled after Bowman had parked, and
     the phone had no way to tell HSF, so the whole day jammed). Three short questions, one screen, then the stop is
     closed at $0 with the reason and HSF hears it at once (DOOR_CANCELED). */
  Screens.doorcx = function (id) {
    var s = getStop(id);
    if (!s) return notFound();
    var c = s.flow.doorCx || { outcome: '', code: '', after: '' };
    var first = rdFirst(s);
    var pick = function (k, v, label, on) {
      return btn(label, 'rd-doorcx-pick', 'btn--big ' + (on ? 'btn--dark' : 'btn--ghost') + ' rd-doorcx-opt', { id: id, k: k, v: v });
    };
    var REASONS = [['CHANGED_MIND', 'Changed their mind'], ['NOT_WHAT_ORDERED', 'Not what they ordered'],
      ['WOOD_QUALITY', 'Did not want this wood'], ['CANT_PAY', 'Could not pay'], ['NO_ROOM', 'No place to put it'], ['OTHER', 'Something else']];
    return {
      title: 'Canceled or refused',
      showBack: true,
      html:
        '<h1 class="rd-h1" data-doorcx="1">What happened at ' + esc(first) + '’s door?</h1>' +
        '<p class="rd-sub">No fee, and you do not need permission to stop. Stay calm and polite.</p>' +
        '<p class="rd-label rd-doorcx-q">1. What did they do?</p>' +
        '<div class="rd-two">' + pick('outcome', 'CANCELED_AT_DOOR', 'They canceled', c.outcome === 'CANCELED_AT_DOOR') +
          pick('outcome', 'REFUSED_AT_DOOR', 'They refused the wood', c.outcome === 'REFUSED_AT_DOOR') + '</div>' +
        '<p class="rd-label rd-doorcx-q">2. Why?</p>' +
        '<div class="rd-doorcx-grid">' + REASONS.map(function (r) { return pick('code', r[0], r[1], c.code === r[0]); }).join('') + '</div>' +
        field(c.code === 'OTHER' ? 'Say why (needed)' : 'Anything to add (optional)',
          textArea('stop.' + id + '.flow.cancelNote', s.flow.cancelNote || '', { rows: 2, placeholder: 'Short and factual' })) +
        '<p class="rd-label rd-doorcx-q">3. Did any wood come off the truck?</p>' +
        '<div class="rd-two">' + pick('after', 'no', 'No', c.after === 'no') + pick('after', 'yes', 'Yes, some', c.after === 'yes') + '</div>' +
        (c.after === 'yes' ? '<p class="rd-sub" data-doorcx-reload="1">Stop unloading and load HSF’s wood back on your truck before you leave.</p>' : ''),
      actionbar: btn('Close this stop at $0', 'rd-doorcx-confirm', 'btn--danger btn--big', { id: id },
        !(c.outcome && c.code && c.after))
    };
  };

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
    /* driver-parity-1: every old work step is on the path again (photo match, cleanup, after photo, showing the
       result), so practice scores all of them, as it did before the redesign. */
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
          '<p class="sub center">The route card says <strong>Expected home: ' + esc(s.expectedHome || 'not known') + '</strong>.</p>' +
          btn('YES — planned absence', 'absent-expected', 'btn--dark btn--big', { id: s.id, v: 'yes' }) +
          btn('NO — they were supposed to be here', 'absent-expected', 'btn--dark btn--big', { id: s.id, v: 'no' })
      };
    }

    /* Expected absence */
    if (f.expectedAbsence === true) {
      var out =
        '<div class="note note--ok"><strong>Planned absence.</strong> Do not knock. Do not call. Do not wait.</div>' +
        (stopPlacementNow(s).text ? '<div class="card"><h2 class="h">Placement / access' + (stopPlacementNow(s).updated ? ' (updated by HSF)' : '') +
            '</h2><p>' + esc(stopPlacementNow(s).text) + '</p></div>'
                     : '<div class="note note--warn">No placement instructions were entered on this card.</div>') +
        (stopNotesNow(s).text ? '<p class="small"><strong>Notes' + (stopNotesNow(s).updated ? ' (updated by HSF)' : '') + ':</strong> ' + esc(stopNotesNow(s).text) + '</p>' : '') +
        rdPhotosHtml(s, 'absent');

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
          (stopPlacementNow(s).text ? '<p>' + esc(stopPlacementNow(s).text) + '</p>' : '<p class="muted">No placement instructions on this card.</p>') +
          (stopNotesNow(s).text ? '<p class="small"><strong>Notes' + (stopNotesNow(s).updated ? ' (updated by HSF)' : '') + ':</strong> ' + esc(stopNotesNow(s).text) + '</p>' : '') +
          rdPhotosHtml(s, 'absent-wait') +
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

  /* THE AGREED PRICE WINS OVER THE COUNT (price-photo-1, owner Bray 2026-11-09). Sarah Lallingham (11/7) had agreed $202
     for 140 pieces; the driver counted 140, tapped "Customer said stop", and this phone asked for $253.72, the count's
     own price, because a counted custom stop never looked at the owner-set total. Now a final count is priced by
     pricing.js agreedCountedCents over the agreed price HSF sent (s.agreedPrice, read live): the agreed price for up
     to the pieces it was agreed for, plus what any EXTRA pieces add on the standard curve. The server's payment check
     and its repricing make the same call (functions/_lib/agreed-price.mjs), so the phone and HSF agree with no signal. */
  /* A package switched to Custom at the door is priced by the count: a total typed for the package is not an agreement
     for a custom count (the server does the same, agreed-price.mjs countRow). */
  function stopAgreedAtCount(s) {
    var a = s && s.sharedStopId && !changedToCustomAtDoor(s) ? s.agreedPrice : null;
    if (!a || a.cents === null || a.cents === undefined) return null;
    return Pricing.agreedCountedCents(a.cents, a.pieces, stopTotalPieces(s), function (n) {
      return serviceCents(s, customTotalCentsNow(n, stdPk(s)));
    });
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
  /* EXTRA WORK BY THE HOUR (extra-work-hourly-1, Driver 4.31.0; a customer 2026-11-01: "$315 plus $32 an hour for
     moving the old wood out of his porch rack", timed at 1 h 13 min, and the payment screen could only ask for $315).
     Lyle puts the line on the order (what, the rate, an estimate); it arrives on the stop that collects, read live.
     The driver times it on its own page before payment (Start / Stop, or the minutes typed), and the stop cannot be
     finished without it. What they owe is the package + an accepted fee + rate x time to the nearest dollar, worked
     out HERE from his own minutes (Pricing.extraWorkCents, the server's same call), so it is right with no signal.
     The minutes go out with the payment and the completion (extra_work_minutes); the server books the same figure. */
  function stopExtraWork(s) {
    var x = s && s.sharedStopId && s.extraWork;
    if (!x || !(Number(x.rateCents) > 0) || s.complimentary || !paymentDue(s) || laterTripFollows(s)) return null;
    return x;
  }
  /* 73, "73", "1:13", "1h 13m" -> minutes; anything else -> null (the server's parseMinutes, same rules). */
  function parseWorkMinutes(v) {
    var t = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
    if (!t) return null;
    var m = null, x;
    if ((x = /^(\d{1,2}):(\d{1,2})$/.exec(t))) m = Number(x[1]) * 60 + Number(x[2]);
    else if ((x = /^(\d{1,2})\s*h(?:ours?|rs?)?\s*(?:(\d{1,3})\s*m(?:in(?:utes?|s)?)?)?$/.exec(t))) m = Number(x[1]) * 60 + Number(x[2] || 0);
    else if ((x = /^(\d{1,4})\s*(?:m|min|mins|minutes?)?$/.exec(t))) m = Number(x[1]);
    return m !== null && m >= 0 && m <= 1440 ? m : null;
  }
  function extraTimerRunning(s) { return !!(s && s.flow && s.flow.extraStartedAt && !s.flow.extraStoppedAt); }
  /* The minutes, in the order he said them: typed (the latest word), the timer, then what HSF already holds. */
  function stopExtraMinutes(s) {
    var x = stopExtraWork(s);
    if (!x) return null;
    var f = s.flow || {};
    if (f.extraTyping) { var t = parseWorkMinutes(f.extraTyped); if (t !== null) return t; }
    if (f.extraMinutes !== null && f.extraMinutes !== undefined && isFinite(f.extraMinutes)) return Number(f.extraMinutes);
    if (x.minutes !== null && x.minutes !== undefined) return Number(x.minutes);
    return null;
  }
  function stopExtraSource(s) {
    var f = (s && s.flow) || {};
    if (f.extraTyping && parseWorkMinutes(f.extraTyped) !== null) return 'TYPED';
    if (f.extraMinutes !== null && f.extraMinutes !== undefined) return f.extraSource || 'TIMER';
    return (s && s.extraWork && s.extraWork.minutesSource) || 'TIMER';
  }
  function stopExtraCents(s) {
    var x = stopExtraWork(s);
    var m = stopExtraMinutes(s);
    return x && m !== null ? Pricing.extraWorkCents(x.rateCents, m) : 0;
  }
  /* The stop cannot finish (or get to payment) until the time is said, and a running timer is stopped. */
  function extraWorkNeedsTime(s) {
    if (!stopExtraWork(s)) return false;
    if (s.flow && s.flow.extraTyping && parseWorkMinutes(s.flow.extraTyped) !== null) return false;
    return extraTimerRunning(s) || stopExtraMinutes(s) === null;
  }
  function rateWords(c) { return '$' + money(fromCents(c)).replace(/\.00$/, '') + ' an hour'; }
  /* "1 h 13 min at $32 an hour = $39" */
  function extraWorkWords(s) {
    var x = stopExtraWork(s), m = stopExtraMinutes(s);
    if (!x) return '';
    return m === null ? rateWords(x.rateCents) + ', not timed yet'
      : Pricing.minutesWords(m) + ' at ' + rateWords(x.rateCents) + ' = $' + money(fromCents(stopExtraCents(s))).replace(/\.00$/, '');
  }
  /* The extra work, said on the stop card before he starts: what, the rate, the estimate, and that he times it. */
  function extraWorkNoteHtml(s) {
    var x = stopExtraWork(s);
    if (!x) return '';
    var m = stopExtraMinutes(s);
    return '<div class="rd-box rd-box--extra" data-extra-work="' + esc(x.id) + '"><span class="rd-note-label">Extra work by the hour</span>' +
      '<span class="rd-check-row"><b>' + esc(x.description) + '</b></span>' +
      '<span class="rd-check-row">' + esc(rateWords(x.rateCents)) +
        (x.estimateMinutes ? ', about ' + esc(Pricing.minutesWords(x.estimateMinutes)) : '') + '. ' +
        (m === null ? 'Time it with the app: it is added to what they owe.' : esc('Timed: ' + extraWorkWords(s) + '.')) +
      '</span></div>';
  }

  function stopDueCents(s) {
    return stopBaseDueCents(s) + stopExtraCents(s);
  }
  /* The package and an accepted fee: everything but the extra work. */
  function stopBaseDueCents(s) {
    if (s.sharedStopId && customCountFinal(s)) {
      if (s.complimentary) return 0;
      var agreed = stopAgreedAtCount(s);
      return (agreed ? agreed.cents : customCountedWoodCents(s)) + stopSurchargeCents(s);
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
    /* A STOP HSF SENT IS NEVER HELD ON ITS CARD (driver-flow-next-1, owner Sun 2026-10-25: "when they go to the next
       one, all they have to do is put in the address and then start sending the messages"). Every field of an HSF
       stop was decided by HSF at approval, and each one that can still come through blank has its answer later, at
       the door, with a default, never as a form between two customers:
         Package       the order's lines (stopLines) are what he counts against;
         Stacked/dumped blank is stacked (the server prices a blank service as the order's: orders.mjs, doorService),
                       and the door can still change it;
         Expected home "Is the customer here?" at the door (hotfix-stop-card-1);
         Review status blank is ASK (the server's default), and the review page has every answer.
       A stop typed on the phone still has to say all four (v4.6, unchanged). */
    if (s && s.sharedOrderId) return [];
    var missing = [];
    if (!s.pkg) missing.push('Package');
    if (!s.service) missing.push('Stacked or dumped');
    /* NOT ASKED OF A STOP HSF SENT (hotfix-stop-card-1, production Sun 2026-10-25). HSF sends "Expected home" as
       UNKNOWN for nearly every order (61 of 63 October stops), which the phone reads as blank, so GO after LOAD READY
       and "Go to <name>" opened the raw Edit form with a disabled "Choose: Expected home" button and the dropdown
       below the fold: Warrick F. sat on his first customer's card unable to drive. Whether the customer is home is
       answered at the door ("Is the customer here?"), so for an HSF stop it is not a card blocker. A stop typed on
       the phone still has to say it. */
    if (!s.expectedHome && !s.sharedOrderId) missing.push('Expected home');
    if (!s.reviewStatus) missing.push('Review status');
    return missing;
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
    var askPay = payAskDue(s) && !!SOP.PAY_ASK;
    if (rdReviewedThanks(s) && SOP.MESSAGES.reviewedThankYou) {
      var rt = SOP.MESSAGES.reviewedThankYou({ title: s.title, name: s.name, topic: r.conversationTopic });
      if (!askPay) return rt;
      /* The ask goes before our info to share, so the website stays alone on the last line (links-last-1). */
      var share = SOP.MESSAGES.referralShareLines ? SOP.MESSAGES.referralShareLines().join('\n\n') : '';
      rt = rt.replace('Your High School Firewood delivery is complete.', 'This is ' + driverIntroName() +
        ' with High School Firewood. Your delivery is complete.');
      return share && rt.indexOf(share) !== -1 ? rt.replace(share, payAskLine(s) + '\n\n' + share) : rt + '\n\n' + payAskLine(s);
    }
    if (askPay) {
      var nm = SOP.greetName(s.title, s.name);
      var lines = ['Hi' + (nm ? ' ' + nm : '') + ', this is ' + driverIntroName() + ' with High School Firewood. ' +
        'Your firewood delivery is complete.' + (f.present === false ? ' Sorry we missed you!' : '')];
      var tp = String(r.conversationTopic || '').trim().replace(/[.!?\s]+$/, '');
      if (f.present !== false && tp) lines.push('I enjoyed talking with you about ' + tp + '.');
      lines.push('We appreciate your business and your support of our students!');
      lines.push(payAskLine(s));
      /* Our info to pass along goes after the ask, so the website (a link) stays alone on the last line (links-last-1). */
      if (rdReferralIncluded(s) && SOP.MESSAGES.referralShareLines) lines = lines.concat(SOP.MESSAGES.referralShareLines());
      return lines.join('\n\n');
    }
    /* Recorded title + last name; with none, Mr./Ms. + last name for an obvious first name, else the first name; or a plain "Thank you." when the stop has no usable name. */
    var name = SOP.greetName(s.title, s.name);
    var parts = ['Thank you' + (name ? ', ' + name : '') + '. Your High School Firewood delivery is complete.'];
    /* Basic normalization only — never rewrite the driver's meaning. */
    var topic = String(r.conversationTopic || '').trim().replace(/[.!?\s]+$/, '');
    if (f.present !== false && topic) {
      parts.push('I enjoyed talking with you about ' + topic + '.');
    }
    /* One enthusiastic closer — the only exclamation point we add. */
    parts.push('We appreciate your business and your support of our students!');
    /* cash-first-1 (owner 2026-10-27): Zelle is said only where cash did not happen, a stop that pays and was not paid
       at the door ("We prefer cash. If cash won't work, you can Zelle <email>."). A paid stop's thanks says nothing
       about money. */
    if (paymentDue(s) && r.payMethod === 'UNPAID' && SOP.ZELLE_FALLBACK) parts.push(SOP.ZELLE_FALLBACK);
    /* OUR INFO TO PASS ALONG (referral-any-1, owner 2026-10-31): they said yes to referring friends, and no other text
       carries it. The reviewed thank-you's own lines: the sentence, the phone, the website on its own line. Placed
       BEFORE any review link, so the review link (the one thing to tap) stays alone on the very last line and the
       website, which is for passing along, is still never mid-sentence. */
    if (rdReferralIncluded(s) && SOP.MESSAGES.referralShareLines) parts = parts.concat(SOP.MESSAGES.referralShareLines());
    /* LINKS LAST, LINES APART (links-last-1, owner 2026-10-31): one blank line between lines so Messages keeps the
       spacing, and the review link alone on the very last line, so it arrives as its own tap target instead of
       buried mid-sentence. */
    if (f.present === false) {
      /* Absent follow-up includes the review link by default. */
      if (settings.reviewLink) {
        parts.push('If you are willing to leave us a review, here is the link:');
        parts.push(settings.reviewLink);
      }
    } else if (r.reviewDetail === 'NEEDS_LINK' && settings.reviewLink) {
      parts.push('Thank you for being willing to leave a review. Here is the link:');
      parts.push(settings.reviewLink);
    }
    return parts.join('\n\n');
  }

  /* NOT PAID AT THE DOOR: THE DONE TEXT ASKS HOW THEY WOULD LIKE TO PAY (pay-later-1, owner 2026-11-07). Any stop that
     owes and was not paid (not home / will pay later, or Didn't pay): it says who is texting ("this is Alton with High
     School Firewood"), what they owe, and ENDS with the ask (cash first at the door; Zelle and Venmo first when they are
     paying later; or "the details are in my earlier text" once the pay link went). Only our info to share (the website)
     may follow it, so a link is still alone on the last line; the review link is its own text right under it
     (composeReviewLinkText). */
  function payAskDue(s) {
    return !!(s && s.result && paymentDue(s) && s.result.payMethod === 'UNPAID' && !serverOnlyDone(s));
  }
  function payAskIn(text) { return String(text || '').indexOf('How would you like to pay?') !== -1; }
  /* "$345", "$345.50", "$1,299": a customer's dollars. */
  function custDollars(cents) {
    var c = Math.max(0, Math.round(Number(cents) || 0));
    var whole = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return '$' + whole + (c % 100 ? '.' + String(100 + (c % 100)).slice(1) : '');
  }
  function driverIntroName() {
    var n = rdDriverFirst();
    return n && n !== 'your name' ? n : 'your driver';
  }
  function payAskLine(s) {
    var due = stopDueCents(s);
    var lead = due > 0 ? 'Your total is ' + custDollars(due) + '. ' : '';
    /* Pay link already texted: point at it, no second ask. Paying later / not home: Zelle and Venmo first (owner 11/7).
       Home and did not pay: cash first, as before. */
    if (isPayLater(s) && s.flow.payLinkSentAt && SOP.payLinkSentLine) return lead + SOP.payLinkSentLine(payLinkMethods().indexOf('VENMO') !== -1);
    if ((isPayLater(s) || s.flow.present === false) && SOP.payLaterAsk) return lead + SOP.payLaterAsk(s.flow.present !== true);
    return lead + SOP.PAY_ASK;
  }
  /* The review link, as its own text, for a stop whose done text carries the payment ask: nobody home (the absent
     follow-up always carried it), or they asked for it texted. Same words as before, the link alone on the last line. */
  function composeReviewLinkText(s) {
    var r = s.result, f = s.flow;
    if (!payAskDue(s) || !settings.reviewLink || laterTripFollows(s)) return '';
    if (f.present === false) {
      if (r.reviewOutcome === 'ALREADY REVIEWED' || s.reviewStatus === 'ALREADY' || String(s.reviewOnFile || '').trim()) return '';
      return 'If you are willing to leave us a review, it means a lot to our students. Here is the link:\n\n' + settings.reviewLink;
    }
    if (r.reviewDetail === 'NEEDS_LINK') return 'Thank you for being willing to leave a review. Here is the link:\n\n' + settings.reviewLink;
    return '';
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

  /* WHICH WOOD, ON THE CUSTOM COUNTER TOO (wood-practice-1, owner 2026-10-30). The counter priced every count on the
     normal 210 / 70 / 20 curve, so a secondary Junior's pieces (180 then, 160 on rev 7) showed less than a Junior's $295. It asks the wood the way a
     custom stop does (the same buttons, the same "Call Bray"), and the counts, the curve and the total follow the
     answer (phoneWoodPricing -> Pricing.packagesForWood, the same chain a stop prices with). No total until he taps one. */
  /* SECONDARY UNTIL HE SWITCHES IT, ON TODAY'S LIST (price-calc-1, owner Bray 2026-11-13: "I'm seeing the OLD pricing
     when a custom order is put together. I type in an amount and I'm not able to select primary or secondary ... The
     order calculator should have the option to switch, and it should default to SECONDARY"). The list is HSF's active
     revision (phoneWoodPricing, never the oldest route on the phone); the wood is a two-way switch that starts on
     Secondary, so a count shows its total at once and the per-piece math is the chosen wood's (Junior 160 secondary,
     210 normal on rev 9). A revision with one list for every wood has nothing to switch. */
  Screens.calculator = function () {
    var wp = phoneWoodPricing();
    var wood = wp.woodMatters ? (woodNorm(shift.calcWood) || DEFAULT_WOOD) : 'NORMAL';
    var p = Pricing.packagesForWood(wp.packages, wp.woodCounts || null, wood);
    var count = sumLoads(shift.calcLoads, shift.calcAdj);
    var dumped = !!shift.calcDumped;
    var opRaw = String(shift.calcOperatorTotal || '').trim();
    var opCents = toCents(parseMoney(opRaw));
    var hasOverride = opRaw !== '' && opCents > 0;
    var woodHtml = wp.woodMatters
      ? '<div class="card" data-calc-wood="' + wood + '">' +
          '<h2 class="h" data-wood-calc="1">Which wood are you stacking?</h2>' +
          '<p class="small muted">Secondary wood unless the order says normal wood. Tap the other one to switch. ' +
            'The piece count is different for each wood; the price of a Junior is the same.</p>' +
          woodChoiceHtml('calc', wood, 'calc-wood', null, function (w) {
            return 'A Junior is about ' + Pricing.packagesForWood(wp.packages, wp.woodCounts || null, w).JUNIOR.count + ' pieces';
          }) +
          woodCallHtml() +
        '</div>'
      : '';

    var baseCents = customTotalCentsNow(count, p);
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
          (wp.woodMatters ? '<div class="kv" data-calc-wood-line="' + wood + '"><dt>Wood</dt><dd>' + esc(WOOD_WORDS[wood]) +
            ' · ' + p.JUNIOR.count + ' pieces is a Junior</dd></div>' : '') +
          '<div class="kv" data-calc-rate="' + Math.round(rate * 100) / 100 + '"><dt>Segment</dt><dd>' + esc(segLabel) + ' ($' + esc(money(fromCents(rate))) + '/pc marginal)</dd></div>' +
          '<div class="kv"><dt>Custom total</dt><dd>$' + esc(money(fromCents(baseCents))) + '</dd></div>' +
          (dumped ? '<div class="kv"><dt>Less 2.5% (pre-selected dump)</dt><dd>&minus;$' + esc(money(fromCents(baseCents - dueCents))) + '</dd></div>' : '') +
        '</dl>' +
        '<div class="total" data-calc-total="' + dueCents + '"><span class="total-label">Current total</span><span class="total-value">$' + esc(money(fromCents(dueCents))) + '</span></div>' +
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
          'Approved HSF formula, computed for you — never estimate arithmetic in your head. ' +
          '<span data-calc-rev="' + esc(String(wp.rev || '')) + '" data-calc-source="' + esc(wp.source || '') + '">Standards rev ' +
          esc(String(wp.rev || settings.pkgRev || 1)) + (wp.source === 'PHONE' ? ' (built into this app; it updates when the phone next checks for a route)' : '') +
          '</span>.</div>' +

        woodHtml +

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

        '<h2 class="h" style="margin-top:22px">Current package pricing' + (wp.woodMatters && wood ? ' · ' + esc(WOOD_WORDS[wood]) : '') + '</h2>' +
        '<dl class="kvlist card" data-calc-packages="1">' +
          ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map(function (k) {
            var dumpedPrice = fromCents(dumpedTotalCents(toCents(p[k].price)));
            return '<div class="kv"><dt>' + esc(SOP.PACKAGE_META[k].label) +
              '<br><span class="small muted">' + p[k].count + ' pieces</span></dt>' +
              '<dd>$' + esc(money(p[k].price)) +
              '<br><span class="small muted">dumped $' + esc(money(dumpedPrice)) + '</span></dd></div>';
          }).join('') +
        '</dl>' +
        '<p class="small muted">Dumped prices assume the 2.5% discount was selected before delivery. The route total still controls.</p>' +
        '<p class="small muted">These come from HSF\u2019s current standards. A real stop always shows its own total.</p>' +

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

  /* PACKAGE PHOTOS AND QR CODES (owner walkthrough round 2, 2026-10-22: "the writing is really weird. It looks
     horrible."). Clean headings, one item per row, the three codes in a grid with a short label under each, and
     nothing that overflows or jumbles at 320, 390, 430 or 200%. Every picture still opens full screen on a tap. */
  Screens.resources = function () {
    /* price-calc-1: a package's pieces in secondary wood (the default), normal wood's beside when they differ. */
    var rwp = phoneWoodPricing();
    var rsec = rwp.woodMatters ? Pricing.packagesForWood(rwp.packages, rwp.woodCounts || null, 'MEXICAN') : rwp.packages;
    var resPieces = function (k) {
      var a = rsec[k] ? Number(rsec[k].count) : null, n = rwp.packages[k] ? Number(rwp.packages[k].count) : null;
      return a !== null && n !== null && a !== n ? a + ' secondary (' + n + ' normal)' : String(n);
    };
    var pkgRow = function (img, name, words) {
      return '<div class="rd-res-row" data-res-photo="' + esc(name) + '">' +
        '<img data-zoom="1" src="' + img + '" alt="Official ' + esc(name) + ' package reference photo">' +
        '<span class="rd-res-txt"><b>' + esc(name) + '</b><span>' + esc(words) + '</span></span></div>';
    };
    var qr = function (img, alt, label) {
      return '<figure class="rd-qr" data-res-qr="' + esc(label) + '"><img data-zoom="1" src="' + img + '" alt="' + esc(alt) + '">' +
        '<figcaption>' + esc(label) + '</figcaption></figure>';
    };
    return {
      title: 'Photos and codes',
      showBack: true,
      rd: true,
      html: rdPage('rd--resources', [
        '<h1 class="rd-h1">Package photos and QR codes</h1>',
        offlineStripHtml(),
        '<p class="rd-sub">They work with no signal. Tap any one to show it full screen.</p>',
        '<h2 class="rd-sec">Package photos</h2>',
        '<div class="rd-res-list">' +
          pkgRow('./assets/img/ref-freshman.jpg', 'Freshman', 'Exactly ' + resPieces('FRESHMAN') + ' pieces') +
          pkgRow('./assets/img/ref-sophomore.jpg', 'Sophomore', 'About ' + resPieces('SOPHOMORE') + ' pieces') +
          pkgRow('./assets/img/ref-junior.jpg', 'Junior', 'About ' + resPieces('JUNIOR') + ' pieces') +
          '<div class="rd-res-row rd-res-row--text" data-res-photo="Senior"><span class="rd-res-txt"><b>Senior</b>' +
            '<span>Three Junior sections. Check each one against the Junior photo.</span></span></div>' +
        '</div>',
        '<h2 class="rd-sec">QR codes</h2>',
        '<div class="rd-qr-grid">' +
          qr('./assets/img/qr-google-review.png', 'Google review QR code', 'Google review') +
          qr('./assets/img/qr-venmo.png', 'High School Firewood Venmo QR code', 'Venmo') +
          qr('./assets/img/qr-zelle.png', 'Official High School Firewood Zelle QR code', 'Zelle') +
        '</div>',
        '<h2 class="rd-sec">Zelle recipient</h2>',
        zelleRecipient()
          ? '<div class="rd-res-list"><div class="rd-res-row rd-res-row--text" data-res-zelle="1"><span class="rd-res-txt"><b>' +
              esc(ZELLE_BUSINESS_NAME) + '</b><span class="rd-res-break">' + esc(zelleRecipient()) + '</span><span class="rd-res-break">Email only, never our phone number.</span></span></div></div>' +
            rdQuiet('Copy the Zelle recipient', 'copy-zelle')
          : '<p class="rd-sub">No Zelle recipient is set up on this phone. Never guess one.</p>',
        settings.reviewLink ? rdQuiet('Copy the review link', 'copy-reviewlink') : '',
        '<h2 class="rd-sec">Quick counter</h2>',
        '<p class="rd-sub">Just a counter. Nothing here is recorded or sent.</p>',
        loadCounterHtml({
          scope: 'quick', id: '', sec: 0,
          loads: (shift.quickCount && shift.quickCount.loads) || [],
          adj: (shift.quickCount && shift.quickCount.adj) || 0,
          target: 0
        }),
        rdTextBtn('Clear the counter', 'quick-clear'),
        '<h2 class="rd-sec">High School Firewood online</h2>',
        '<div class="rd-list">' +
          rdLinkRow('Instagram<small>Needs signal</small>', 'https://www.instagram.com/highschoolfirewood/', ' target="_blank" rel="noopener"') +
          rdLinkRow('Facebook<small>Needs signal</small>', 'https://www.facebook.com/highschoolfirewood/', ' target="_blank" rel="noopener"') +
        '</div>',
        '<h2 class="rd-sec">Planning targets</h2>',
        '<div class="rd-res-list">' + SOP.SPEED_TARGETS.map(function (t) {
          return '<div class="rd-res-row rd-res-row--text"><span class="rd-res-txt"><b>' + esc(t[0]) + '</b><span>' + esc(t[1]) + '</span></span></div>';
        }).join('') + '</div>'
      ])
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

  /* A payment is recorded when a way was picked, and cash with the amount he has (driver-walkthrough-fixes-1: practice
     scored "CASH (amount not seen)" 23 of 23). Missing the amount is a miss. */
  function payRecordedOk(s) { return !!(s && s.result && s.result.payMethod) && !cashAmountMissing(s); }

  function pStop(cfg) {
    var st = newStop();
    Object.keys(cfg).forEach(function (k) { st[k] = cfg[k]; });
    if (!st.plannedEta) st.plannedEta = nowHHMM();
    /* wood-practice-1 (owner 2026-10-30): a practice stop knows both woods like a real one, so "Which wood are you
       stacking?" comes after I'm parked, the targets follow it, and a custom count asks it before the total. */
    if (!st.woodPricing) st.woodPricing = phoneWoodPricing();
    /* price-calc-1: a practice stop is secondary wood unless its scenario says normal (owner 2026-11-08). */
    if (!st.woodType) st.woodType = DEFAULT_WOOD;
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
  /* price-calc-1: a practice stop's package price is today's list (phoneWoodPricing: HSF's active revision), the same
     list its woodPricing carries, never the phone's install-time Settings. */
  function pkgPriceStr(k) { return money(fromCents(pkgPriceCents(k, phoneWoodPricing().packages))); }
  function dumpedPriceStr(k) { return money(fromCents(dumpedTotalCents(pkgPriceCents(k, phoneWoodPricing().packages)))); }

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
            'TEACHING: the stop starts with the arrival-time text. Open your map, type the time it shows, ' +
            'and HSF writes the text with 5 minutes to spare. Text opens Messages to the customer with the ' +
            'words filled in (and copied too). If the copy fails, Messages does NOT open: an empty addressed ' +
            'message is worse than none. Send it, come back, and tap I sent it. Start driving. Then do the ' +
            'whole stop, and the thank-you text at the end the same way.'
        });
      },
      /* driver-parity-1: the tutorial walks the real stop, the ETA text first, and is scored like the old practice. */
      checks: [
        ['Typed the arrival time the map shows', function (s) { return !!s.flow.mapsArrival; }],
        ['Opened the arrival-time text in Messages', function (s) { return !!s.flow.etaTextOpenedAt; }],
        ['Said the ETA text was sent BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Parked before touching the phone', chk('flow.parked')],
        ['Knocked and said who you are', function (s) { return s.flow.present === true; }],
        ['Explained the agenda', chk('flow.checks.agenda')],
        ['Moisture demonstration', chk('flow.checks.moisture')],
        ['Confirmed placement', chk('flow.checks.placement')],
        ['Delivered and counted', chk('flow.checks.delivered')],
        ['Matched the official Sophomore photo', function (s) { return visualSatisfied(s); }],
        ['Cleanup with blower or broom', chk('flow.checks.cleanup')],
        ['After photo taken', chk('flow.checks.photo')],
        ['Showed result / above-and-beyond', chk('flow.checks.shown')],
        ['Payment recorded', function (s) { return !paymentDue(s) || payRecordedOk(s); }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')],
        ['Opened the thank-you text in Messages', function (s) { return !!s.flow.thankYouOpenedAt; }],
        ['Thank-you marked sent', chk('flow.thankYouSent')]
      ]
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
          notes: 'PRACTICE: a normal stacked delivery with the customer home. The customer pays the full amount in CASH when asked and happily agrees to scan the review QR. Work every step, adding each wheelbarrow to the count.'
        });
      },
      checks: [
        ['Made the on-my-way text (Text or Copy)', function (s) { return !!(s.flow.etaTextOpenedAt || s.flow.etaTextCopiedAt); }],
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Parked before touching the phone', chk('flow.parked')],
        ['Reviewed the customer card', chk('flow.cardReviewed')],
        ['Confirmed enough wood', chk('flow.enoughWood')],
        ['Knocked and said who you are', function (s) { return s.flow.present === true; }],
        ['Explained the agenda', chk('flow.checks.agenda')],
        ['Moisture demonstration', chk('flow.checks.moisture')],
        ['Confirmed placement', chk('flow.checks.placement')],
        ['Delivered and counted', chk('flow.checks.delivered')],
        ['Stacked neatly', chk('flow.checks.neat')],
        ['Count recorded load by load', function (s) { return stopLoadEntryCount(s) >= 1; }],
        ['Matched the official Sophomore photo', function (s) { return visualSatisfied(s); }],
        ['Cleanup with blower or broom (your own broom or blower)', chk('flow.checks.cleanup')],
        ['After photo taken', chk('flow.checks.photo')],
        ['Showed result / above-and-beyond', chk('flow.checks.shown')],
        ['Payment recorded as CASH, with the amount you have', function (s) { return s.result.payMethod === 'CASH' && !cashAmountMissing(s); }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Asked for referrals (the customer reviewed)', function (s) { return !!s.flow.referralAnswer; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')],
        ['Made the thank-you text (Text or Copy)', function (s) { return !!(s.flow.thankYouOpenedAt || s.flow.thankYouCopiedAt); }],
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
        ['Made the on-my-way text (Text or Copy)', function (s) { return !!(s.flow.etaTextOpenedAt || s.flow.etaTextCopiedAt); }],
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Answered YES to "expected to be absent"', function (s) { return s.flow.expectedAbsence === true; }],
        ['Judged placement/access sufficient', function (s) { return s.flow.infoSufficient === true; }],
        ['Delivered and counted', chk('flow.checks.delivered')],
        ['Stacked neatly', chk('flow.checks.neat')],
        ['Cleanup done', chk('flow.checks.cleanup')],
        ['Matched the official Junior photo', function (s) { return visualSatisfied(s); }],
        /* Nobody home: the after photo is the proof of the delivery. */
        ['Completion photo affirmed', chk('flow.checks.photo')],
        ['Absent-customer video checklist complete', function (s) {
          return SOP.VIDEO_STEPS.every(function (v) { return !!s.flow.videoChecks[v.id]; });
        }],
        ['Video marked sent to the customer', chk('flow.videoSent')],
        ['Payment status recorded', function (s) { return payRecordedOk(s); }],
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
        ['Made the on-my-way text (Text or Copy)', function (s) { return !!(s.flow.etaTextOpenedAt || s.flow.etaTextCopiedAt); }],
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
        ['Payment status recorded', function (s) { return payRecordedOk(s); }],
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
          var expect = dumpedTotalCents(pkgPriceCents('SOPHOMORE', stdPk(s)));
          var amt = s.result.amountCollected === '' ? stopDueCents(s) : toCents(parseMoney(s.result.amountCollected));
          return amt === expect;
        }],
        ['Payment recorded', function (s) { return payRecordedOk(s); }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    senior: {
      title: 'Senior delivery',
      sub: 'Three separate Junior visual checks',
      build: function () {
        return pStop({
          name: 'Tom Price', title: 'Mr.', phone: '(555) 010-0006',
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
        ['Payment recorded', function (s) { return payRecordedOk(s); }],
        ['Review handled', function (s) { return !!s.result.reviewOutcome; }],
        ['Pulled away before phone actions', chk('flow.pulledAway')]
      ]
    },

    zelle: {
      title: 'Zelle / unpaid',
      sub: 'Zelle to highschool.firewood@gmail.com, never the phone · confirm the LLC name · UNPAID if unclear',
      build: function () {
        return pStop({
          name: 'Nora Bell', title: 'Mrs.', phone: '(555) 010-0007',
          address: '66 Chestnut Gap Rd (practice)',
          pkg: 'FRESHMAN', amountDue: pkgPriceStr('FRESHMAN'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES', payMethodKnown: 'ZELLE',
          placement: 'Beside the front porch steps.',
          notes: 'PRACTICE: the customer wants to pay by Zelle. It goes to highschool.firewood@gmail.com, never our phone number. Confirm the recipient shows as HIGH SCHOOL FIREWOOD LLC, or, if you cannot confirm the payment completed, mark it UNPAID.'
        });
      },
      checks: [
        ['Made the on-my-way text (Text or Copy)', function (s) { return !!(s.flow.etaTextOpenedAt || s.flow.etaTextCopiedAt); }],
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
      sub: 'Add every wheelbarrow (your own wheelbarrow) to the count as you stack',
      build: function () {
        return pStop({
          name: 'Walt Greer', title: 'Mr.', phone: '(555) 010-0008',
          address: '12 Beaver Run (practice)',
          pkg: 'JUNIOR', amountDue: pkgPriceStr('JUNIOR'), service: 'STACKED',
          reviewStatus: 'ASK',
      reviewOnFile: '',      // operator-prepared context, e.g. 'Susan Smith'
          expectedHome: 'YES',
          placement: 'Along the back porch rail.',
          notes: 'PRACTICE: on Stack and count, type each wheelbarrow (your own wheelbarrow) and tap Add as you go — at least three separate wheelbarrows — instead of remembering one big number.'
        });
      },
      checks: [
        ['At least three separate loads recorded', function (s) { return (s.flow.loads[0] || []).length >= 3; }],
        ['All delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Matched the official Junior photo', function (s) { return visualSatisfied(s); }],
        ['Payment recorded', function (s) { return payRecordedOk(s); }],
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
        ['Made the on-my-way text (Text or Copy)', function (s) { return !!(s.flow.etaTextOpenedAt || s.flow.etaTextCopiedAt); }],
        ['Entered the Maps/Waze arrival and sent the ETA text BEFORE driving', chk('flow.etaTextSent')],
        ['Started driving only after the ETA text', chk('flow.startedDriving')],
        ['Loads recorded', function (s) { return stopLoadEntryCount(s) >= 1; }],
        ['All delivery steps complete', function (s) { return workStepsComplete(s); }],
        ['Collected exactly the formula amount', function (s) {
          var due = stopDueCents(s);
          var col = s.result.amountCollected === '' ? due : toCents(parseMoney(s.result.amountCollected));
          return due > 0 && col === due;
        }],
        ['Payment recorded', function (s) { return payRecordedOk(s); }],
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
        ['Amount updated to the configured Junior price', function (s) { return toCents(parseMoney(s.amountDue)) === pkgPriceCents('JUNIOR', stdPk(s)); }],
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
        ['Amount updated to the configured Sophomore price', function (s) { return toCents(parseMoney(s.amountDue)) === pkgPriceCents('SOPHOMORE', stdPk(s)); }],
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
        var pk = stdPk(st);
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
      sub: 'Different truck today: send the TRUCK CHANGE update',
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

  /* THE WHOLE ROUTE DAY, IN ORDER (practice-fix, owner Bray 2026-11-22, practising with the crew). Practice starts at
     the first customer, so the barn on this branch ("I'm at the barn", the gear, LOAD READY and its way back, GO) and the
     end of the day were never in front of a new driver until his first real morning. One folded list, in the real
     app's own button words; nothing to tap, nothing recorded. */
  function practiceDayHtml() {
    var steps = [
      'The night before: <b>Prepare for tomorrow</b>. Tick your wheelbarrow, strap and blower or broom.',
      'At the barn: tap <b>I’m at the barn</b> when you pull in.',
      'HSF gives you your <b>HSF shirt</b>, <b>moisture meter</b> and <b>payment envelope</b>. Tick what is in your truck right now.',
      'Load the truck. Tap <b>LOAD READY</b>, then <b>GO</b>. Count wrong? <b>Not ready yet? Fix the count</b> works until GO.',
      'Every customer: the practice stops below. Tapped a step too soon? The page gives you a way back until the wood is delivered.',
      'End of the day: <b>Finish the day</b>. Hand in the payment envelope with the cash and checks, and return the shirt and the meter.'
    ];
    return '<details class="help" data-practice-day="1" style="margin-bottom:12px"><summary>How a route day goes</summary>' +
      '<div class="help-body"><ol style="margin:0;padding-left:20px">' +
      steps.map(function (t) { return '<li style="margin-bottom:6px">' + t + '</li>'; }).join('') + '</ol>' +
      '<p class="small muted mb0">Practice starts at the first customer. The barn steps happen on your real route morning.</p></div></details>';
  }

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
        youBringHtml('setup') +
        (gearAll('setup') ? '' : '<p class="small" data-gear="practice-hint"><strong>Tick what you bring first. Then the practice stops open.</strong></p>') +
        practiceDayHtml() +
        /* NO TRAINING GATE (owner 10/17): practice is offered, never required, and nothing waits on it. */
        '<h2 class="h" data-practice-start="1">Start with these</h2>' +
        '<p class="small muted">Four everyday stops. Practice as often as you like; nothing here is sent or saved to a real route.</p>' +
        '<ul class="list">' + coreRows + '</ul>' +
        '<h2 class="h" style="margin-top:20px">When something goes sideways</h2>' +
        '<p class="small muted">More practice for the stops that do not go to plan.</p>' +
        '<ul class="list">' + advRows + '</ul>' +
        '<div class="hr"></div>' +
        btn('Reset practice progress', 'practice-reset', 'btn--ghost') +
        btn('Exit Practice Mode', 'practice-exit', 'btn--dark')
    };
  };

  /* THE PRACTICE RESULT (driver-parity-1, owner 2026-10-20: finishing practice jumped to Home). The score first, what
     was missed, then Practice again or Done, scored by the same checks the old practice used. */
  Screens.presult = function () {
    var key = practiceState.scenario;
    var sc = key && SCENARIOS[key];
    var res = key && practiceState.results[key];
    if (!sc || !res) {
      return {
        title: 'Practice', showBack: false, rd: true,
        html: rdPage('', ['<h1 class="rd-h1">No practice run to show</h1>']),
        actionbar: rdMain('Practice a stop', 'goto-practicehub')
      };
    }
    var allPass = res.passed === res.total;
    var missed = res.detail.filter(function (r) { return !r.pass; });
    var done = res.detail.filter(function (r) { return r.pass; });
    var row = function (r) {
      return '<div class="rd-tick' + (r.pass ? '' : ' rd-tick--missed') + '" aria-pressed="' + (r.pass ? 'true' : 'false') +
        '" data-result="' + (r.pass ? 'pass' : 'miss') + '"><span class="rd-tick-box" aria-hidden="true">' +
        (r.pass ? '&#10003;' : '&#10007;') + '</span><span class="rd-tick-txt">' + esc(r.label) + '</span></div>';
    };
    return {
      title: 'Practice result',
      showBack: false,
      rd: true,
      html: rdPage('', [
        '<p class="rd-kicker">' + esc(sc.title) + '</p>',
        '<h1 class="rd-h1" data-practice-score="' + res.passed + '/' + res.total + '">' + res.passed + ' of ' + res.total + '</h1>',
        '<p class="rd-big">' + (allPass ? 'Every step done. Nice work.' : 'Look at what you missed, then run it again.') + '</p>',
        missed.length ? '<p class="rd-label">What you missed</p><div class="rd-ticks" data-missed="1">' + missed.map(row).join('') + '</div>' : '',
        done.length ? '<p class="rd-label" style="margin-top:12px">What you did</p><div class="rd-ticks">' + done.map(row).join('') + '</div>' : '',
        '<details class="help"><summary>Send the result to the owner</summary><div class="help-body">' +
          msgBlock(buildTrainingMessage(key)) +
          '<div class="btn-row">' + btn('Copy', 'training-copy', 'btn--dark', { scenario: key }) +
          btn('Share', 'training-share', 'btn--primary', { scenario: key }) + '</div></div></details>'
      ]),
      actionbar: rdStepBar(rdTextBtn('Done', 'practice-exit'), rdMain('Practice again', 'practice-again'))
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
  /* STOPS HE LEAVES OPEN (move-stop-1): "The office moved these / I'm not doing them". Only stops HSF knows (a shared
     stop id) that are still open on this phone; the close carries them (leave_open) and HSF keeps them owed. */
  function leftOpenIds() {
    var l = shift.leaveOpen;
    if (!l || !Array.isArray(l.ids)) return [];
    var open = unresolvedStops().map(function (s) { return s.sharedStopId; });
    return l.ids.filter(function (id) { return open.indexOf(id) !== -1; });
  }
  function stillToAnswer() {
    var left = leftOpenIds();
    return unresolvedStops().filter(function (s) { return !(s.sharedStopId && left.indexOf(s.sharedStopId) !== -1); });
  }
  function leaveableStops() {
    return stillToAnswer().filter(function (s) {
      return !!s.sharedStopId && !(s.result && (s.result.payMethod || s.result.completedAt));
    });
  }
  function finishBlockers(except) {
    var out = [];
    var open = stillToAnswer();
    if (open.length) out.push(open.length === 1 ? 'One stop is still open.' : open.length + ' stops are still open.');
    if (!shift.returnConfirmedAt) out.push('Confirm where you ended up.');
    var leftAll = returnOutstanding();
    var skip = except || [];
    var leftOnly = leftAll && leftAll.filter(function (i) { return skip.indexOf(i.key) === -1; });
    if (!closeoutDone() && !(skip.length && leftOnly && leftOnly.length === 0)) {
      var left = leftOnly;
      out.push(!departureListOn() ? 'Finish the closeout checklist.'
        : (left === null ? 'Checking the return list with HSF.'
          : (left.length <= 2
              ? 'Still to hand over: ' + left.map(function (i) { return i.label; }).join(', ') + '.'
              /* The rows below name each one; the sentence does not read them all out twice. */
              : left.length + ' things still to hand over.')));
    }
    return out;
  }
  /* FINISH DAY, BEFORE THE CLOSE (owner 2026-10-22): the official end is checked, and "Anything that went wrong" is
     answered here, on the last page (nothing typed is an answer too). Returns false when the end time is refused. */
  function finishPrepare() {
    /* THE OFFICIAL END (owner 2026-10-22): his last event, or the time he typed with a reason. */
    var endWhy = finishEndWhy();
    if (endWhy) { toast(endWhy); return false; }
    /* "Anything that went wrong" is answered here, on the last page; nothing typed is an answer too. */
    if (departureListOn() && window.HSF && HSF.shared && returnItemOut('PROBLEMS')) {
      HSF.shared.confirmReadiness('PROBLEMS', { date: readinessDate(), phase: 'RETURN', routeId: readinessRouteId(),
        note: String(shift.extraIssues || '').trim() || 'Nothing reported' });
    }
    if (!departureListOn()) SOP.END_CHECKLIST.forEach(function (i) { shift.endChecklist[i.id] = true; });
    return true;
  }
  /* What the pages said, as the close's facts: the money, the property, the official end and why it changed. */
  function finishHandoffs() {
    var legacy = legacyEndDone();
    var moneyH = handoffFrom(['CASH_CHECKS'], legacy && shift.endChecklist.cash);
    var property = handoffFrom(['HSF_SHIRT', 'MOISTURE_METER', 'EXTRA_WOOD'],
      legacy && shift.endChecklist.shirt && shift.endChecklist.gear && shift.endChecklist.wood);
    /* What the pages said, in the close's own two facts (owner 2026-10-22). Cash he still carries did not change
       hands: an EXCEPTION with the amount, and HSF's cash custody keeps it open until Lyle marks it received. */
    if (shift.finishCashHow === 'TEXTED') {
      moneyH = { state: 'EXCEPTION', note: 'Cash with the driver: $' + money(fromCents(shift.finishCashCents || 0)) + '. He texted Lyle to drop it off.' };
    } else if (shift.finishCashHow === 'HANDED' || shift.finishCashHow === 'NONE') {
      moneyH = { state: 'DONE', note: shift.finishCashHow === 'NONE' ? 'No cash or checks today.' : '' };
    }
    var gearWords = function (v) {
      return FINISH_GEAR.filter(function (g) { return gearAnswer(g.key) === v; }).map(function (g) {
        /* The driver's own words on a reported problem travel with it. */
        var it = returnItem(g.key), note = it && it.note ? String(it.note).trim() : '';
        return g.label + (v === 'MISSING' && note && note !== 'Missing' ? ': ' + note : '');
      }).join(', ');
    };
    if (FINISH_GEAR.every(function (g) { return !!gearAnswer(g.key); })) {
      property = gearWords('MISSING')
        ? { state: 'EXCEPTION', note: 'Missing: ' + gearWords('MISSING') + (gearWords('KEPT') ? '. Kept for next time: ' + gearWords('KEPT') : '') }
        : { state: 'DONE', note: gearWords('KEPT') ? 'Kept for next time: ' + gearWords('KEPT') : '' };
    }
    var endAt = new Date(finishEndMs()).toISOString();
    var endNote = finishEndChanged()
      ? 'End changed from ' + fmtClock(lastEventAt()) + ' to ' + fmtClock(endAt) + ': ' + String(shift.endReason || '').trim() : '';
    return { money: moneyH, property: property, endAt: endAt, endNote: endNote };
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

  /* WHAT THE DRIVER HANDS OVER, PER CUSTOMER (driver-walkthrough-fixes-1). The cash he holds, the checks, and the
     Venmo and Zelle payments that are already in HSF's account, each with the name and the amount the phone
     recorded. Only amounts he actually entered count (routeTotals' rule). */
  function handoverMoney() {
    /* Integer cents, never floats (CLAUDE.md money invariant). Each amount is what he recorded at the stop, which is
       the stop's frozen customer total (an accepted long-distance fee included) when he tapped "I have the $X". */
    var out = { cashCents: 0, checks: [], cashList: [], electronic: [], checkCents: 0 };
    shift.stops.forEach(function (s) {
      if (s.status !== 'COMPLETE' || !s.result) return;
      var r = s.result;
      var entered = String(r.amountCollected || '').trim() !== '';
      var c = entered ? toCents(parseMoney(r.amountCollected)) : 0;
      var row = { who: s.name || 'A customer', cents: c, entered: entered,
        split: entered && c === stopDueCents(s) ? rdBreakdownWords(s) : '' };
      if (r.payMethod === 'SPLIT') {
        /* split-pay-1: each way where it belongs: his cash part in the envelope, the Venmo or Zelle part in HSF's account. */
        splitOf(s).parts.forEach(function (p) {
          if (!p.amount_cents) return;
          var part = { who: (s.name || 'A customer') + ' (paid two ways)', cents: p.amount_cents, entered: true, split: '' };
          if (p.method === 'CASH') { out.cashCents += p.amount_cents; out.cashList.push(part); }
          else if (p.method === 'CHECK') { out.checkCents += p.amount_cents; out.checks.push(part); }
          else { part.how = SPLIT_WORDS[p.method]; part.payer = String(r.payerName || '').trim(); out.electronic.push(part); }
        });
        return;
      }
      if (r.payMethod === 'CASH') { out.cashCents += c; out.cashList.push(row); }
      else if (r.payMethod === 'CHECK') { out.checkCents += c; out.checks.push(row); }
      else if (r.payMethod === 'VENMO' || r.payMethod === 'ZELLE') {
        row.how = r.payMethod === 'VENMO' ? 'Venmo' : 'Zelle';
        row.payer = String(r.payerName || '').trim();
        out.electronic.push(row);
      }
    });
    return out;
  }
  function handoverLine(x, extra) {
    return '<span class="rd-check-row" data-handover-row="1">' + esc(x.who) + ': <b>' +
      (x.entered ? '$' + esc(money(fromCents(x.cents))) : 'amount not entered') + '</b>' + (extra ? ' ' + extra : '') +
      (x.split ? '<br><span class="small" data-handover-split="1">' + esc(x.split) + '</span>' : '') + '</span>';
  }

  /* FINISH THE DAY, ONE TASK PER PAGE (driver-walkthrough-fixes-1; owner 2026-10-22). The old screen was 3,400 px,
     19 buttons, "TAP WHEN HANDED OVER:" seven times and a "Completion photos uploaded" nobody could do. Now:
       1. Where are you?   the barn, or a hand-off (the return record). Skipped once the phone knows from location
                           (returnFromLocation, not built yet: it returns nothing today);
       2. Cash             the exact cash per customer and the total to hand in (fee included), the Venmo and Zelle
                           list, then "Text Lyle to drop off the cash". The cash stays WITH THE DRIVER on HSF's books
                           (cash custody) until the Operator marks it received;
       3. Gear             the HSF shirt, the moisture meter and any extra wood: returned, kept for next time, or
                           missing, each recorded on the return list (kept stays out with him, missing is a problem);
       4. Time             the official end time, from his last event, editable with a reason: pay runs from the told
                           start to this end. FINISH DAY;
       5. Done.
     The day summary, the end-of-day update, the timing log and clearing the phone are folded away. */
  function returnFromLocation() {
    /* Owner 2026-10-22: "Where are you?" will come from location. Until that is built nothing is known here, so the
       page is always asked; when this returns { kind: 'BARN' } (or HANDOFF with a label) the page is skipped. */
    return null;
  }
  var FINISH_GEAR = [
    { key: 'HSF_SHIRT', label: 'HSF shirt', legacy: 'shirt' },
    { key: 'MOISTURE_METER', label: 'Moisture meter', legacy: 'gear' },
    { key: 'EXTRA_WOOD', label: 'Extra wood on the truck', legacy: 'wood' }
  ];
  function returnItem(key) {
    return (returnItemsNow() || []).filter(function (i) { return i.key === key; })[0] || null;
  }
  function returnItemOut(key) {
    var i = returnItem(key);
    return !!i && !returnAnswered(i);
  }
  function cashStepDone() {
    if (!departureListOn()) return !!(shift.endChecklist.cash && shift.endChecklist.digital);
    if (returnItemsNow() === null) return false;
    return !returnItemOut('CASH_CHECKS') && !returnItemOut('ELECTRONIC') && !!shift.finishCashAt;
  }
  function gearAnswer(key) {
    var local = (shift.finishGear || {})[key];
    if (local) return local;
    var i = returnItem(key);
    if (!i) return '';
    return i.state === 'CONFIRMED' ? 'RETURNED' : i.state === 'PROBLEM' ? 'MISSING' : i.state === 'NOT_APPLICABLE' ? 'KEPT' : '';
  }
  function gearStepDone() {
    var all = FINISH_GEAR.every(function (g) { return !!gearAnswer(g.key); });
    return all && !!shift.finishGearAt;
  }
  function finishStepNow() {
    if (!shift.returnConfirmedAt && !returnFromLocation()) return 1;
    if (!cashStepDone()) return 2;
    if (!gearStepDone()) return 3;
    return 4;
  }
  /* The official end, proposed from his last event: the return, a reload's return, or the last stop finished. */
  function lastEventAt() {
    var best = 0;
    var take = function (v) { var t = typeof v === 'number' ? v : Date.parse(v || ''); if (isFinite(t) && t > best) best = t; };
    take(shift.returnConfirmedAt);
    shift.stops.forEach(function (s) { take(s.result && s.result.completedAt); });
    Object.keys(shift.loads || {}).forEach(function (k) { take((shift.loads[k] || {}).returnedAt); });
    return best || Date.now();
  }
  function clockOfMs(ms) { var d = new Date(ms); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function finishEndMs() {
    var base = lastEventAt();
    var c = String(shift.endClock || '').trim();
    var m = /^(\d{1,2}):(\d{2})$/.exec(c);
    if (!m) return base;
    var d = new Date(base); d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    return d.getTime();
  }
  function finishEndChanged() {
    var c = String(shift.endClock || '').trim();
    return !!c && c !== clockOfMs(lastEventAt());
  }
  function finishEndWhy() {
    if (finishEndMs() > Date.now() + 2 * 60000) return 'The end time cannot be later than now.';
    if (finishEndChanged() && !String(shift.endReason || '').trim()) return 'Say why the time is different.';
    return '';
  }
  function finishSummaryHtml(dc) {
    var rt = routeTotals();
    return '<details class="help" data-day-summary="1"><summary>Day summary and timing log</summary><div class="help-body">' +
      '<dl class="kvlist">' +
        '<div class="kv"><dt>Cash</dt><dd>$' + esc(money(rt.totals.CASH)) + '</dd></div>' +
        '<div class="kv"><dt>Checks</dt><dd>$' + esc(money(rt.totals.CHECK)) + '</dd></div>' +
        '<div class="kv"><dt>Venmo</dt><dd>$' + esc(money(rt.totals.VENMO)) + '</dd></div>' +
        '<div class="kv"><dt>Zelle</dt><dd>$' + esc(money(rt.totals.ZELLE)) + '</dd></div>' +
        '<div class="kv"><dt>Didn’t pay</dt><dd>$' + esc(money(rt.totals.UNPAID)) + '</dd></div>' +
      '</dl>' +
      field('Reviews expected', textInput('shift.reviewsExpectedOverride',
        shift.reviewsExpectedOverride === '' ? String(rt.reviews) : shift.reviewsExpectedOverride,
        { type: 'number', inputmode: 'numeric' }), 'Counted from customers who said yes. Change it if it is wrong.') +
      '<p class="rd-label">The end-of-day update</p>' +
      msgBlock(buildRouteCompleteMessage()) +
      '<div class="btn-row">' + btn('Copy', 'routecomplete-copy', 'btn--ghost btn--sm') + btn('Share', 'routecomplete-share', 'btn--ghost btn--sm') + '</div>' +
      '<p class="rd-label">Every stop</p>' +
      '<div class="btn-row">' + btn('Copy the route summary', 'summary-copy', 'btn--ghost btn--sm') + btn('Share', 'summary-share', 'btn--ghost btn--sm') + '</div>' +
      '<p class="rd-label">Timing log (no customer details)</p>' +
      '<div class="btn-row">' + btn('Copy timing log', 'timing-copy', 'btn--ghost btn--sm') + btn('Share', 'timing-share', 'btn--ghost btn--sm') + '</div>' +
      /* CLEARING IS THE LAST THING, AND ONLY AFTER THE DAY IS CLOSED (5.0H.66). */
      '<div style="margin-top:14px">' +
        btn('Clear customer details from this phone', 'clear-shift', 'btn--danger btn--sm', null, !dc.closed) +
        (dc.closed ? '' : '<p class="rd-why">Finish the day first. Clearing before then would erase work nobody has recorded.</p>') +
      '</div>' +
    '</div></details>';
  }
  function cashTextToLyle(m) {
    var who = firstNameOf(pairedName() || canonicalDriverName() || shift.driverName || '') || 'your driver';
    var parts = ['$' + money(fromCents(m.cashCents)) + ' in cash'];
    if (m.checks.length) parts.push(m.checks.length + ' check' + (m.checks.length === 1 ? '' : 's') + ' ($' + money(fromCents(m.checkCents)) + ')');
    return 'Hi, this is ' + who + '. I have ' + parts.join(' and ') + ' from today’s deliveries. When can I drop it off?';
  }

  /* THE DAY HSF DID NOT CLOSE (driver-close-1, Bowman 11/14 4:51 PM: "I clicked finish day and it says my day is closed").
     The server refused it because a customer is still open there: the phone finished the customer, the finish never
     reached HSF. Each open customer is named with one question, "Did you deliver <name>?":
       DELIVERED      sends the missing finish through the outbox (HSF.shared.answerOpenStop; no time is made up for it)
       NOT DELIVERED  tells the office in words; the stop stays open for a person.
     Then the close is asked again at once, and FINISH DAY asks again whenever he likes. */
  function refusedOpenStops(dc) {
    var answers = (dc.record && dc.record.answers) || {};
    return (dc.open_stops || []).map(function (o) {
      var id = String(o.route_stop_id || '');
      var mine = shift.stops.filter(function (x) { return x.sharedStopId === id; })[0] || null;
      return { id: id, name: (mine && mine.name) || o.customer_name || 'A customer', stop: mine,
        answer: answers[id] || null, canLeave: o.can_leave === true };
    }).filter(function (o) { return !!o.id; });
  }
  function finishRefusedPage(dc) {
    var open = refusedOpenStops(dc);
    var online = true;
    try { online = navigator.onLine !== false; } catch (e) { online = true; }
    var parts = ['<h1 class="rd-h1" data-day-closed="0" data-close-refused="' + esc(dc.reason || 'REFUSED') + '">Your day is NOT closed</h1>'];
    if (open.length) {
      parts.push('<p class="rd-sub" data-refused-why="1">HSF still has ' + (open.length === 1 ? esc(open[0].name)
        : open.length + ' customers') + ' open, so it did not close your day.</p>');
      open.forEach(function (o) {
        var box = '<div class="rd-box rd-open-stop" data-open-stop="' + esc(o.id) + '" data-answer="' + esc(o.answer || '') + '">';
        if (o.answer === 'DELIVERED') {
          parts.push(box + '<p class="rd-strong">' + esc(o.name) + '</p><p class="rd-sub">You said delivered. ' +
            (online ? 'It is going to HSF now.' : 'It goes to HSF as soon as you have signal.') + '</p></div>');
        } else if (o.answer === 'LEFT_OPEN') {
          parts.push(box + '<p class="rd-strong">' + esc(o.name) + '</p><p class="rd-sub">You said the office moved it, or you are not ' +
            'doing it. Mr. Ashcroft has it; it stays owed. ' + (online ? 'It is going to HSF now.' : 'It goes to HSF as soon as you have signal.') + '</p></div>');
        } else if (o.answer === 'NOT_DELIVERED') {
          parts.push(box + '<p class="rd-strong">' + esc(o.name) + '</p><p class="rd-sub">You said not delivered. ' +
            'Mr. Ashcroft settles it, and your day closes when he does.</p>' +
            phoneAction('Call Mr. Ashcroft', settings.operatorPhone, 'btn--ghost rd-quiet') + '</div>');
        } else {
          parts.push(box + '<p class="rd-strong">Did you deliver ' + esc(o.name) + '?</p>' +
            '<div class="rd-choices">' + rdChoice('Delivered', 'close-ans-delivered', false, { id: o.id }) +
            rdChoice('Not delivered', 'close-ans-not', false, { id: o.id }) +
            /* move-stop-1: nothing delivered there, so he may leave it open and still finish his day. */
            (o.canLeave ? rdChoice('The office moved it / I’m not doing it', 'close-ans-leave', false, { id: o.id }) : '') +
            '</div></div>');
        }
      });
    } else {
      parts.push('<p class="rd-sub" data-refused-why="1">' + esc(dc.says || 'HSF did not accept the close.') + '</p>');
    }
    var unanswered = open.filter(function (o) { return !o.answer; }).length;
    return {
      title: 'Finish the day', showBack: true, rd: true,
      html: rdPage('rd--refused', parts),
      actionbar: rdMain('Finish the day', 'finish-day', null, unanswered > 0,
        unanswered ? 'Answer for ' + (unanswered === 1 ? 'the customer' : 'each customer') + ' first.' : '')
    };
  }
  function answerRefusedStop(id, delivered) {
    var dc = dayClose();
    var o = refusedOpenStops(dc).filter(function (x) { return x.id === id; })[0];
    if (!o || !(window.HSF && HSF.shared && HSF.shared.answerOpenStop)) return;
    var s = o.stop;
    var review = s && s.result && s.result.reviewOutcome
      ? { outcome: s.result.reviewOutcome, detail: s.result.reviewDetail || '' } : null;
    HSF.shared.answerOpenStop({ routeStopId: id, delivered: delivered, name: o.name,
      completePayload: s ? completeEventPayload(s) : null, reviewStatus: review
    }).then(function (res) {
      if (!res || !res.ok) { toast('That did not save on this phone. Try again.'); render(); return; }
      if (res.closed) {
        var rec = dayClose().record;
        if (rec && rec.closed_at) { shift.endedAt = rec.closed_at; saveShift(); }
        toast('Day closed');
      } else {
        toast(delivered ? 'Sent. HSF closes your day when it has it.' : 'Mr. Ashcroft will settle it.');
      }
      render();
    });
  }

  Screens.endroute = function () {
    if (departureListOn() && HSF.shared.readinessState && !HSF.shared.readinessState() &&
        HSF.shared.loadReadiness) {
      HSF.shared.loadReadiness(readinessDate());
    }
    var open = unresolvedStops();
    var dc = dayClose();
    var goingTo = (shift.returningTo || settings.loadLocation || '').trim();
    var auto = returnFromLocation();
    if (!dc.closed && !shift.returnConfirmedAt && auto) recordReturn(auto.kind || 'BARN', auto.label || '', true);

    /* 5. DONE: say so, and what happens to his hours, in his words (never PAID: Bray records a payment). */
    if (dc.closed) {
      var payState = dc.pay_state || (dc.record && dc.record.pay_state) || null;
      var reviewed = payState === 'READY_TO_PAY' || payState === 'PAID' || payState === 'PARTIAL';
      return {
        title: 'Finish the day', showBack: true, rd: true,
        html: rdPage('rd--done', [
          '<div class="rd-done-check" aria-hidden="true">&#10003;</div>',
          '<h1 class="rd-h1" data-day-closed="1">Day closed. Nice work.</h1>',
          '<p class="rd-sub" data-close-sync="' + (dc.synced ? 'synced' : 'waiting') + '">' + (dc.synced
            ? 'Your day ended at ' + esc(fmtClock(dc.record && dc.record.closed_at)) + '. ' +
              (reviewed ? 'Your hours have gone over for pay review.' : 'The owner has it. Your hours go over for pay review.')
            : 'Your day ended at ' + esc(fmtClock(dc.record && dc.record.closed_at)) + '. It is saved on this phone and goes up on its own the next time you have signal. You can close the app.') +
          '</p>',
          shift.finishCashHow === 'TEXTED' && shift.finishCashCents > 0
            ? '<p class="rd-sub" data-cash-with-you="1">You still have $' + esc(money(fromCents(shift.finishCashCents))) + ' in cash and checks. Drop it off with Mr. Ashcroft.</p>' : '',
          finishSummaryHtml(dc)
        ]),
        actionbar: rdMain('Done', 'goto-home')
      };
    }

    /* HSF REFUSED THE CLOSE (driver-close-1): the day is NOT closed, and the customer HSF still has open is named. */
    if (dc.refused) return finishRefusedPage(dc);

    var step = finishStepNow();
    var label = '<p class="rd-step" data-finish-step="' + step + '/4">Step ' + step + ' of 4</p>';
    var left = leftOpenIds();
    var toAnswer = stillToAnswer();
    var openBanner = toAnswer.length
      ? rdBanner('open-stops', toAnswer.length === 1 ? 'One stop is still open.' : toAnswer.length + ' stops are still open.',
          'Finish ' + (toAnswer.length === 1 ? 'it' : 'them') + ' or record what happened before you close the day.',
          rdQuiet('Open the stops', 'goto-stops'),
          /* NOT A DEAD END (move-stop-1, Desmond 11/22): the office moved them, or he is not doing them. */
          leaveableStops().length ? rdQuiet('The office moved ' + (toAnswer.length === 1 ? 'it' : 'these') + ' / I’m not doing ' +
            (toAnswer.length === 1 ? 'it' : 'them'), 'finish-leave-open') : '')
      : '';
    if (left.length) {
      var leftNames = unresolvedStops().filter(function (s) { return left.indexOf(s.sharedStopId) !== -1; })
        .map(function (s) { return s.name || s.address || 'A customer'; });
      openBanner += '<div class="rd-box" data-left-open="' + left.length + '"><p class="rd-sub">You are leaving ' +
        esc(leftNames.join(', ')) + ' open. The office has ' + (left.length === 1 ? 'it' : 'them') +
        ' and ' + (left.length === 1 ? 'it stays' : 'they stay') + ' owed. Nothing is paid or recorded there.</p>' +
        rdTextBtn('Undo', 'finish-leave-undo') + '</div>';
    }
    var blockers = finishBlockers();
    var blockList = '<ul class="rd-sub small" id="finishBlockers" style="margin:0 0 10px;padding-left:20px">' +
      blockers.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>';
    var page = function (parts, bar) {
      return { title: 'Finish the day', showBack: true, rd: true, html: openBanner + rdPage('', parts.concat([finishSummaryHtml(dc)])), actionbar: bar };
    };

    /* 1. WHERE ARE YOU? Tapped there, not on the way: it is what HSF pays the end of the day from. */
    if (step === 1) {
      return page([
        label,
        '<h1 class="rd-h1">Where are you?</h1>',
        '<p class="rd-big">Tap this when you are actually there, not on the way.</p>',
        '<div hidden>' + blockList + '</div>'
      ], rdStepBar(rdTextBtn('I handed off somewhere else', 'confirm-return-handoff'),
        rdMain('I’m back at the barn', 'confirm-return-barn')));
    }

    var where = shift.returnKind === 'HANDOFF'
      ? 'Handed off at ' + esc(shift.returnLabel || goingTo) + ' at ' + esc(fmtClock(shift.returnConfirmedAt)) + '.'
      : 'Back at the barn at ' + esc(fmtClock(shift.returnConfirmedAt)) + '.';
    var whereLine = '<p class="rd-sub" data-return-said="' + esc(shift.returnKind || 'BARN') + '">' + where + '</p>';
    var fetching = departureListOn() && returnItemsNow() === null;

    /* 2. CASH: the exact amounts, the total to hand in, the Venmo and Zelle list, then the text to Lyle. */
    if (step === 2) {
      var m = handoverMoney();
      var total = m.cashCents + m.checkCents;
      var parts = [label, '<h1 class="rd-h1">Cash to hand in</h1>', whereLine, '<div hidden>' + blockList + '</div>'];
      if (total > 0) {
        parts.push('<div class="rd-box" data-handover="cash"><span class="rd-note-label">Total to hand in</span>' +
          '<span class="rd-money" data-cash-total="' + esc(money(fromCents(total))) + '">$' + esc(money(fromCents(total))) + '</span>' +
          m.cashList.map(function (x) { return handoverLine(x, 'cash'); }).join('') +
          m.checks.map(function (x) { return handoverLine(x, 'check'); }).join('') + '</div>');
        parts.push('<p class="rd-sub" data-envelope-line="FINISH">Keep it all in the HSF payment envelope. The envelope is what you hand in.</p>');
        parts.push('<p class="rd-sub">It stays with you, on HSF’s books, until Mr. Ashcroft marks it received.</p>');
      } else {
        parts.push('<p class="rd-big" data-handover="none">No cash or checks today.</p>');
      }
      if (m.electronic.length) {
        parts.push('<div class="rd-box" data-handover="electronic"><span class="rd-note-label">Venmo and Zelle (already in HSF’s account)</span>' +
          m.electronic.map(function (x) { return handoverLine(x, esc(x.how) + (x.payer ? ' from ' + esc(x.payer) : '')); }).join('') + '</div>');
      }
      if (fetching) parts.push('<p class="rd-sub">Checking the return list with HSF…</p>');
      var cashBar;
      if (total <= 0) cashBar = rdMain('Next', 'finish-cash', { v: 'none' }, fetching, fetching ? 'Checking the list with HSF. One moment.' : '');
      else if (!shift.cashTextedAt) {
        cashBar = rdStepBar(rdTextBtn('I gave it to Mr. Ashcroft in person', 'finish-cash', { v: 'handed' }),
          rdMain('Text Mr. Ashcroft to drop off the cash', 'cash-text-lyle'));
      } else {
        cashBar = rdStepBar(rdTextBtn('Text him again', 'cash-text-lyle'),
          rdMain('I texted him. Next', 'finish-cash', { v: 'texted' }, fetching, fetching ? 'Checking the list with HSF. One moment.' : ''));
      }
      return page(parts, cashBar);
    }

    /* 3. GEAR: each HSF thing he was given, returned, kept for next time, or missing. */
    if (step === 3) {
      var rows = FINISH_GEAR.map(function (g) {
        var a = gearAnswer(g.key);
        return '<div class="rd-gear" data-gear-row="' + esc(g.key) + '"><p class="rd-strong" style="margin:14px 0 6px">' + esc(g.label) + '</p>' +
          '<div class="rd-choices">' +
            rdChoice('Returned', 'finish-gear', a === 'RETURNED', { key: g.key, v: 'RETURNED' }) +
            rdChoice('Kept for next time', 'finish-gear', a === 'KEPT', { key: g.key, v: 'KEPT' }) +
            rdChoice('Missing', 'finish-gear', a === 'MISSING', { key: g.key, v: 'MISSING' }) +
          '</div></div>';
      }).join('');
      var allGear = FINISH_GEAR.every(function (g) { return !!gearAnswer(g.key); });
      return page([label, '<h1 class="rd-h1">HSF gear</h1>', '<div hidden>' + blockList + '</div>', rows],
        rdStepBar(departureListOn() ? rdTextBtn('Something else did not come back', 'goto-return') : '',
          rdMain('Next', 'finish-gear-next', null, !allGear || fetching, fetching ? 'Checking the list with HSF. One moment.' : 'Answer each one.')));
    }

    /* 4. TIME: the official end, then FINISH DAY. */
    var proposed = lastEventAt();
    /* "Anything that went wrong" is answered by the Finish tap itself, so it never greys the button. */
    var blockers4 = finishBlockers(['PROBLEMS']);
    var why = finishEndWhy() || blockers4[0] || '';
    return page([
      label,
      '<h1 class="rd-h1">When did your day end?</h1>',
      '<p class="rd-sub">Your pay runs from the start time you were told to this time. It is filled in from ' +
        (shift.returnConfirmedAt && Date.parse(shift.returnConfirmedAt) === proposed ? 'when you got back' : 'your last stop') + '.</p>',
      '<input type="time" class="rd-end-time" data-bind="shift.endClock" aria-label="End time" value="' + esc(String(shift.endClock || '').trim() || clockOfMs(proposed)) + '">',
      finishEndChanged()
        ? field('Why is it different? (required)', textInput('shift.endReason', shift.endReason, { placeholder: 'e.g. I helped unload at the barn' }))
        : '',
      field('Anything that went wrong today? (optional)', textArea('shift.extraIssues', shift.extraIssues, { rows: 2, placeholder: 'Nothing' })),
      blockers4.length ? '<ul class="rd-sub small" id="finishBlockers" style="margin:0 0 10px;padding-left:20px">' +
        blockers4.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>' : '<ul id="finishBlockers" hidden></ul>'
    ], rdStepBar(rdTextBtn('That is not where I ended up', 'undo-return'),
      rdMain('Finish the day', 'finish-day', null, !!why, why)));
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
  var currentBack = null;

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

  var PRACTICE_ALLOWED = { welcome: 1, help: 1, done: 1, eta: 1, stopcard: 1, practice: 1, presult: 1, stop: 1, stopedit: 1, change: 1, invhelp: 1, outbox: 1, truck: 1, reference: 1, resources: 1, calculator: 1, operator: 1, load: 1, loadwood: 1, readiness: 1 };


  function render() {
    syncIdentityCopies();
    route = parseHash();

    /* mydata (Delete my data) is reachable on a phone that is not set up yet: it is a page about the driver's
       rights, and App Review opens it before it has paired. */
    /* TAPPING A NAME IS THE WHOLE SETUP (design D1). A phone that is paired is set up: the truck HSF has on
       file is adopted, and there is nothing else to fill in before Home. The truck, the offline download and
       Add to Home Screen happen on their own or live on Help. */
    if (!settings.configured && rdPaired()) rdAutoConfigure();
    if (!settings.configured && route.name !== 'setup' && route.name !== 'offlinetest' && route.name !== 'mydata') {
      location.replace('#/setup');
      return;
    }

    /* A PHONE RE-PAIRED TO A DIFFERENT DRIVER IS ASKED WHAT HE BRINGS AGAIN, where it is asked anyway: the gear
       record names its driver, so another driver's ticks are not his (gearTicks) and Prepare for tomorrow and
       START TODAY ask him fresh. Ticks made before anyone was paired belong to whoever pairs next. */
    if (settings.configured && !practiceState.active) {
      var gr = gearRead(), gid = gearDriverId();
      if (gr && !gr.driver && gid) { gr.driver = gid; gearWrite(gr); }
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
        ? 'TUTORIAL: practice customer on a fake number, nothing reaches anybody real'
        : 'PRACTICE: nothing is sent';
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

    /* THE HEADER (design): HSF on the left, or Back inside a task; Help on the right, except on Help itself and
       on the first screen of an unpaired phone. Back inside a delivery steps to the page before. */
    el('appbarTitle').textContent = view.title || 'High School Firewood';
    el('backBtn').hidden = !view.showBack;
    el('appbarMark').hidden = !!view.showBack;
    var hb = el('helpBtn');
    if (hb) hb.hidden = !!view.noHelp || route.name === 'help' || (route.name === 'setup' && !settings.configured);
    currentBack = view.back || null;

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

    var key = screenKey();
    var sameScreen = (key === lastScreenKey);
    var keepY = window.pageYOffset || document.documentElement.scrollTop || 0;
    lastScreenKey = key;

    var main = el('main');
    main.innerHTML = locationLiveLineHtml({ noLiveLine: !!view.noLiveLine }) + (view.html || '');

    var bar = el('actionbar');
    bar.classList.toggle('rd-bar', !!view.rd);
    if (view.actionbar) {
      bar.innerHTML = view.actionbar;
      bar.hidden = false;
      main.classList.add('has-actionbar');
    } else {
      bar.innerHTML = '';
      bar.hidden = true;
      main.classList.remove('has-actionbar');
    }

    /* THE LAST LINE IS NEVER UNDER THE BAR (driver-parity-1, owner 2026-10-20: on the agenda and the moisture pages
       the last point could not be scrolled into view, and the page bounced back up). The bottom padding was a fixed
       160px; a bar with a text button above the red one, at the phone's text size, is taller than that, so the
       last lines sat under it and the end of the page bounced back. The padding is now the bar's real height. */
    rdPadForBar();

    if (sameScreen) {
      /* Clamp: the content may have shrunk since the tap. */
      var maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(keepY, maxY));
    } else {
      window.scrollTo(0, 0);
    }
    startTimerIfNeeded();
    startExtraClockIfNeeded();
    startBarnClockIfNeeded();
    startGoalClockIfNeeded();
  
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
    hydrateOrderPhotos();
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
    '.flow.mapsArrival', 'shift.endClock', '.flow.extraTyped'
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
    if (bar.innerHTML !== view.actionbar) { bar.innerHTML = view.actionbar; rdPadForBar(); }
  }
  function rdPadForBar() {
    try {
      var bar = el('actionbar'), main = el('main');
      if (!bar || !main || !main.style) return;
      if (bar.hidden) { main.style.paddingBottom = ''; return; }
      main.style.paddingBottom = Math.max(160, Math.ceil(bar.getBoundingClientRect().height) + 24) + 'px';
    } catch (e) { /* layout only: never breaks a screen */ }
  }
  window.addEventListener('resize', function () { try { rdPadForBar(); } catch (e) { /* layout only */ } });

  /* split-pay-1: a typed way (or the tip) on a split moves the one amount, and the sum line says the difference live. */
  function splitAfterEdit(bind) {
    var m = /^stop\.([^.]+)\.result\.(splitCash|splitCheck|splitVenmo|splitZelle|tipAmount)$/.exec(String(bind || ''));
    if (!m) return;
    var st = getStop(m[1]);
    if (!isSplitPay(st)) return;
    splitSyncAmount(st);
    saveShift();
    var box = el('rdSplitSum');
    if (box) box.innerHTML = splitSumHtml(st);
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
    splitAfterEdit(bind);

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
    /* THE NUMBER ON A COUNTER, TYPED (driver-walkthrough-fixes-1): it becomes the total; the wheelbarrows already
       added stay as they are and the difference is an adjustment, as the old SET TOTAL did. */
    if (t.getAttribute && t.getAttribute('data-countset')) {
      var c = resolveCounter({ scope: t.getAttribute('data-scope'), id: t.getAttribute('data-id'), sec: t.getAttribute('data-sec') });
      var n = parseInt(t.value, 10);
      if (c && isFinite(n) && n >= 0) { c.setAdj(n - sumLoads(c.arr, 0)); saveShift(); }
      render();
      return;
    }
    var bind = t.getAttribute && t.getAttribute('data-bind');
    if (!bind) return;
    setByPath(bind, t.value);
    splitAfterEdit(bind);
    /* v4.6: iOS fires `change` from a time input while the wheel picker is
       still open. A full render would replace the input and snap the picker
       shut mid-scroll — so time inputs that still have focus only soft-
       refresh; the full render happens on blur below. */
    if (t.type === 'time' && document.activeElement === t) { softRefresh(); return; }
    if (shouldRerender(bind) || t.tagName === 'SELECT') render();
    else softRefresh();
  });

  /* THE MAP APP HE TAPS IS THE ONE HE USES (owner walkthrough round 2): remembered, so next time it is the button. */
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('[data-nav-app]') : null;
    if (!a) return;
    var v = a.getAttribute('data-nav-app');
    if (v && settings.navApp !== v) { settings.navApp = v; saveSettings(); }
  }, true);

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
      /* "Get today's route" means it (stale-route-1): an earlier day still on the phone gives way to the route HSF
         has now. A route in progress today is never given up by this tap (HSF.shared.takeTodayRoute). */
      var fromHelp = /^#\/help/.test(location.hash || '');
      var get = HSF.shared.takeTodayRoute ? HSF.shared.takeTodayRoute() : HSF.shared.sync({ manual: true });
      Promise.resolve(get).then(function () { if (fromHelp) go('home'); else render(); },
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
    /* FINISH THE DAY, CASH (owner 2026-10-22): the text to Lyle with the amount, and the answer recorded on the return
       list. The cash itself stays WITH THE DRIVER on HSF's books (cash custody) until the Operator marks it received. */
    'cash-text-lyle': function () {
      var m = handoverMoney();
      textCustomer(settings.operatorPhone, cashTextToLyle(m));
      shift.cashTextedAt = new Date().toISOString();
      saveShift();
      render();
    },
    'finish-cash': function (d) {
      var m = handoverMoney();
      var total = m.cashCents + m.checkCents;
      var how = d && d.v === 'handed' ? 'HANDED' : (d && d.v === 'texted' ? 'TEXTED' : 'NONE');
      shift.finishCashHow = how;
      shift.finishCashCents = total;
      shift.finishCashAt = new Date().toISOString();
      saveShift();
      if (!departureListOn()) {
        shift.endChecklist.cash = true; shift.endChecklist.digital = true; saveShift(); render(); return;
      }
      if (!window.HSF || !HSF.shared) return;
      var date = readinessDate(), rid = readinessRouteId();
      var amount = '$' + money(fromCents(total));
      var calls = [];
      if (returnItemOut('CASH_CHECKS')) {
        calls.push(how === 'HANDED'
          ? HSF.shared.confirmReadiness('CASH_CHECKS', { date: date, phase: 'RETURN', routeId: rid, note: 'Handed to Lyle in person: ' + amount })
          : HSF.shared.confirmReadiness('CASH_CHECKS', { date: date, phase: 'RETURN', routeId: rid, state: 'NOT_APPLICABLE',
              note: how === 'TEXTED' ? 'With the driver: ' + amount + '. He texted Lyle to drop it off.' : 'No cash or checks today.' }));
      }
      if (returnItemOut('ELECTRONIC')) {
        calls.push(HSF.shared.confirmReadiness('ELECTRONIC', { date: date, phase: 'RETURN', routeId: rid,
          note: m.electronic.length ? m.electronic.map(function (x) { return x.who + ' ' + x.how + ' $' + money(fromCents(x.cents)); }).join('; ') : 'None today.' }));
      }
      Promise.all(calls).then(function () { render(); }, function () { render(); });
      render();
    },
    /* FINISH THE DAY, GEAR: returned (custody closed), kept for next time (it stays out with him), or missing. */
    'finish-gear': function (d) {
      var g = FINISH_GEAR.filter(function (x) { return x.key === d.key; })[0];
      if (!g) return;
      if (!shift.finishGear || typeof shift.finishGear !== 'object') shift.finishGear = {};
      shift.finishGear[g.key] = d.v;
      saveShift();
      if (!departureListOn()) { shift.endChecklist[g.legacy] = true; saveShift(); render(); return; }
      if (!window.HSF || !HSF.shared) { render(); return; }
      var st = d.v === 'RETURNED' ? 'CONFIRMED' : (d.v === 'KEPT' ? 'NOT_APPLICABLE' : 'PROBLEM');
      HSF.shared.confirmReadiness(g.key, { date: readinessDate(), phase: 'RETURN', routeId: readinessRouteId(), state: st,
        note: d.v === 'KEPT' ? 'Kept for next time' : (d.v === 'MISSING' ? 'Missing' : null) })
        .then(function () { render(); }, function () { render(); });
      render();
    },
    'finish-gear-next': function () {
      if (!FINISH_GEAR.every(function (g) { return !!gearAnswer(g.key); })) { toast('Answer each one'); return; }
      shift.finishGearAt = new Date().toISOString();
      saveShift();
      render();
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
        title: 'Switch driver?',
        bodyHtml: '<p>The route already downloaded stays on the phone. The next driver taps their name, and the Operator approves this phone for them.</p>',
        confirmLabel: 'Switch driver', danger: true,
        onConfirm: function () {
          /* A phone that has never recorded what its driver brings still remembers WHOSE phone it
             was, so the next driver is asked. */
          try { if (!gearRead() && gearDriverId()) gearWrite({ driver: gearDriverId(), items: {}, on: '', for: '', setup: false }); } catch (e) { /* fine */ }
          if (window.HSF && HSF.shared) HSF.shared.unpair(); closeModal(); go('setup');
        }
      });
    },

    'goto-home': function () { go('home'); },
    /* The checklist lives where it is used: Prepare before the route day, Start today on it. */
    'goto-checklist': function () { go(routeDayAhead() ? 'checkapp' : 'start'); },
    /* Start here (driver-walkthrough-fixes-1): either button means it has been seen. */
    'welcome-done': function () { settings.welcomeSeenFor = gearDriverId() || 'seen'; saveSettings(); go('home'); },
    'welcome-practice': function () { settings.welcomeSeenFor = gearDriverId() || 'seen'; saveSettings(); Actions['goto-practice'](); },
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
    /* I'M AT THE BARN (barn-checkin-1). Saved on the phone at once, sent with one fresh fix (queued with no signal), and
       location sharing turns on for the route. Then the gear. */
    'barn-checkin': function () {
      var date = heldRouteDate() || bizToday();
      var routeId = readinessRouteId() || (shift.sharedRoute && (shift.sharedRoute.route_id || shift.sharedRoute.routeId)) || null;
      if (window.HSF && HSF.shared && HSF.shared.checkInAtBarn) {
        HSF.shared.checkInAtBarn({ routeId: routeId, date: date }).then(function (res) {
          var d = res && res.ok ? (res.data || {}) : null;
          if (d && d.verdict === 'OFF_SITE' && d.says) toast(d.says);
          render();
        }, function () { render(); });
      }
      toast('Checked in ' + fmtClock(Date.now()));
      go('start');
    },
    /* on-time-1 */
    'goto-late': function () { go('late'); },
    'late-eta': function (d) {
      var mins = Number(d.min), date = d.date || heldRouteDate() || bizToday();
      if (!(mins > 0)) return;
      if (!(window.HSF && HSF.shared && HSF.shared.reportRunningLate)) { toast('Call the owner and tell him.'); go('home'); return; }
      HSF.shared.reportRunningLate(date, mins).then(function (res) {
        toast(res && res.ok ? 'HSF knows. Drive safe.' : (res && res.offline ? 'Saved on this phone. It goes to HSF when you have signal.'
          : ((res && res.message) || 'That did not go through. Call the owner.')));
        render();
      });
      go('home');
    },
    /* no-idle-1: Ask to come early -> the ready text in Messages, and HSF told he asked; then what they said. */
    'early-ask': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var at = Number(d.v);
      if (!(at > 0)) return;
      s.flow.earlyAsk = { at: at, askedAt: Date.now() };
      textCustomer(s.phone, earlyAskText(s, at), { stopId: s.id, kind: 'EARLY_ASK' });
      if (!practiceState.active && s.sharedStopId && window.HSF && HSF.shared && HSF.shared.reportEarlyAsk) {
        HSF.shared.reportEarlyAsk({ routeStopId: s.sharedStopId, proposedMin: at });
      }
      saveShift();
      render();
    },
    'early-answer': function (d) {
      withStop(d.id, function (s) {
        var v = d.v === 'YES' ? 'YES' : 'NO';
        s.flow.earlyAnswer = v;
        if (!practiceState.active && s.sharedStopId && window.HSF && HSF.shared && HSF.shared.reportEarlyAnswer) {
          HSF.shared.reportEarlyAnswer({ routeStopId: s.sharedStopId, answer: v });
        }
      });
      toast(d.v === 'YES' ? 'Great. Text them your arrival time and go.' : 'Okay. Keep their time.');
    },
    'gap-why': function (d) {
      withStop(d.id, function (s) {
        var g = s.flow.gapAsk;
        if (!g || s.flow.gapReason) return;
        s.flow.gapReason = d.v;
        if (!practiceState.active && s.sharedStopId && window.HSF && HSF.shared && HSF.shared.reportGapReason) {
          HSF.shared.reportGapReason({ routeStopId: s.sharedStopId, reason: d.v, gapMinutes: g.actual, plannedDriveMinutes: g.planned });
        }
      });
      toast('Thanks.');
    },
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
    /* live-track-1: the explainer's button. The phone's own prompt; the answer is told to HSF as it changes. */
    'loc-ask': function () {
      if (!(window.HSF && HSF.shared && HSF.shared.requestLocationPermission)) return;
      toast('Your phone will ask now');
      HSF.shared.requestLocationPermission().then(function () { render(); }, function () { render(); });
    },
    'loc-later': function () { locAskLater = true; render(); },
    'getapp-later': function () {
      try { localStorage.setItem(GETAPP_LATER_KEY, bizToday()); } catch (e) { /* shown again next render */ }
      render();
    },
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
          '<p>Not the barn. So where are the extra wood, the equipment and the cash?</p>' +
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
      toast('Return cleared. Say it again when you are there.');
      render();
    },

    /* FINISH DAY (5.0H.66). Local first, verified, then queued. */
    'finish-day': function () {
      if (!finishPrepare()) return;
      /* The same list the screen shows, never a second one (DP1). */
      var blockers = finishBlockers();
      if (blockers.length) {
        toast(blockers[0]);
        var list = el('finishBlockers');
        if (list && list.scrollIntoView) list.scrollIntoView({ block: 'center' });
        return;
      }
      var open = unresolvedStops();
      var leaving = leftOpenIds();
      var hf = finishHandoffs();
      var moneyH = hf.money, property = hf.property, endAt = hf.endAt, endNote = hf.endNote;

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
        moneyHandoff: moneyH.state,
        moneyNote: moneyH.note,
        propertyHandoff: property.state,
        propertyNote: property.note,
        stopsTotal: shift.stops.length,
        stopsSettled: settled,
        closedAt: endAt,
        endNote: endNote,
        /* move-stop-1: the stops he leaves open, and why. */
        leaveOpen: leaving.length ? { stopIds: leaving, why: (shift.leaveOpen && shift.leaveOpen.why) || 'OFFICE_MOVED' } : null
      }).then(function (res) {
        if (res && !res.ok && res.refused) {
          /* HSF REFUSED IT (driver-close-1): not closed, and the page names who is still open. The driver has said
             his day ended, so location sharing still stops here, as it did. */
          endLocationSharing('DAY_CLOSED');
          toast('HSF did not close your day');
          render();
          return;
        }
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

    'close-ans-delivered': function (d) { answerRefusedStop(d.id, true); },
    /* move-stop-1: "The office moved it / I'm not doing it" for a customer HSF named when it refused the close. */
    'close-ans-leave': function (d) {
      if (!(window.HSF && HSF.shared && HSF.shared.leaveOpenStop)) return;
      HSF.shared.leaveOpenStop({ routeStopId: d.id, why: 'OFFICE_MOVED' }).then(function (res) {
        if (!res || !res.ok) { toast('That did not save on this phone. Try again.'); render(); return; }
        if (res.closed) {
          var rec = dayClose().record;
          if (rec && rec.closed_at) { shift.endedAt = rec.closed_at; saveShift(); }
          toast('Day closed');
        } else toast('Mr. Ashcroft has it. HSF closes your day when it hears.');
        render();
      });
    },
    /* move-stop-1: the stops still open, left for the office ("The office moved these / I'm not doing them"). */
    'finish-leave-open': function () {
      var list = leaveableStops();
      if (!list.length) return;
      openModal({
        title: list.length === 1 ? 'Leave this stop open?' : 'Leave these stops open?',
        bodyHtml: '<ul class="rd-sub" data-leave-list="' + list.length + '" style="padding-left:20px">' + list.map(function (s) {
            return '<li>' + esc(s.name || s.address || 'A customer') + '</li>'; }).join('') + '</ul>' +
          '<p>Nothing is delivered or paid there. HSF keeps ' + (list.length === 1 ? 'it' : 'them') + ' as still owed and tells ' +
          'Mr. Ashcroft by name. You can finish your day.</p>' +
          '<div class="rd-choices">' + rdChoice('The office moved ' + (list.length === 1 ? 'it' : 'them') + ' to another driver', 'leave-open-why', false, { v: 'OFFICE_MOVED' }) +
            rdChoice('I’m not doing ' + (list.length === 1 ? 'it' : 'them'), 'leave-open-why', false, { v: 'NOT_DOING' }) + '</div>',
        confirmLabel: 'Cancel',
        onConfirm: function () { closeModal(); }
      });
    },
    'leave-open-why': function (d) {
      var list = leaveableStops();
      shift.leaveOpen = { ids: list.map(function (s) { return s.sharedStopId; }), why: d.v === 'NOT_DOING' ? 'NOT_DOING' : 'OFFICE_MOVED', at: Date.now() };
      saveShift();
      closeModal();
      toast(list.length === 1 ? 'Left open. Finish your day.' : list.length + ' stops left open. Finish your day.');
      render();
    },
    'finish-leave-undo': function () { shift.leaveOpen = null; saveShift(); render(); },
    'moved-away-ok': function () { shift.movedAwayNotice = []; saveShift(); render(); },
    'close-ans-not': function (d) { answerRefusedStop(d.id, false); },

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
    /* WHICH WOOD IS ON THE TRUCK (wood-at-barn-1). Saved on the phone first, then sent (queued offline). */
    'load-wood': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var v = woodNorm(d && d.v);
      if (!v) return;
      var st = loadState(n);
      st.wood = v;
      st.woodAt = new Date().toISOString();
      st.woodSeq = (Number(st.woodSeq) || 0) + 1;
      if (d && d.then === 'tick') shift.startChecklist.load = true;
      saveShift();
      sharedLoadEvent(n, 'WOOD_LOADED', 'Driver: ' + WOOD_WORDS[v] + ' on the truck', undefined, undefined, undefined,
        { wood: v, seq: st.woodSeq });
      toast(WOOD_WORDS[v] + ' on load ' + n);
      if (d && d.then === 'tick') { go('start'); return; }
      go('load/' + n);
    },
    'load-wood-change': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      if (st.confirmedAt || st.leftBarnAt) { render(); return; }
      st.woodPrev = st.wood || '';
      st.wood = '';
      saveShift();
      go('loadwood/' + n);
    },
    'load-confirm': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      if (st.confirmedAt) { render(); return; }
      /* ARE YOU SURE? (driver-walkthrough-fixes-1). A barn count above about 120% of the target is asked about once,
         with the target in front of him; "Yes" records exactly what he counted, "Fix the count" goes back to it. */
      var bevA = barnEventFor(n);
      var tgt = bevA && bevA.count === 'COUNT' && !loadHasFill(n) ? Number(loadCountTarget(n, bevA)) || 0 : 0;
      var cnt = barnCountTotal(n);
      if (tgt > 0 && barnOverCount(cnt, tgt) && !(d && d.sure)) {
        openModal({
          title: 'Are you sure? Target is ' + tgt,
          bodyHtml: '<p>You counted <strong>' + cnt + '</strong> pieces. The target for this load is <strong>' + tgt +
            '</strong>. Check the number before you load ready.</p>',
          confirmLabel: 'Yes, ' + cnt + ' is right',
          cancelLabel: 'Fix the count',
          onConfirm: function () { closeModal(); Actions['load-confirm']({ id: n, sure: 1 }); }
        });
        return;
      }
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
      /* wood-at-barn-1: LOAD READY carries the wood he said, so HSF has it even if the answer itself never landed. */
      sharedLoadEvent(n, 'LOAD_CONFIRMED', '', undefined, undefined, undefined, loadWoodOf(n) ? { wood: loadWoodOf(n) } : null,
        Number(st.reopenSeq) || 0);
      toast(bevC ? 'Load ' + n + ' ready' : 'Load ' + n + ' confirmed');
      render();
    },
    /* LOAD READY TAPPED TOO SOON (driver-undo-1): before GO, he can take it back and fix the count. The first LOAD READY
       stays on record; LOAD_REOPENED says it was taken back, and the next LOAD READY is a new one. */
    'load-reopen': function (d) {
      var n = Math.max(1, parseInt(d && d.id, 10) || activeLoad());
      var st = loadState(n);
      if (!st.confirmedAt || st.leftBarnAt) { render(); return; }
      st.reopenSeq = (Number(st.reopenSeq) || 0) + 1;
      st.confirmedAt = null;
      st.countCompletedAt = null;
      saveShift();
      sharedLoadEvent(n, 'LOAD_REOPENED', 'Driver: not ready yet', undefined, undefined, undefined, null, st.reopenSeq);
      toast('Load ' + n + ' is open again. Fix it, then tap ready.');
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
      if (first) departNow(goToNextStop);
      else goToNextStop();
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
      /* practice-eta-1: a sample map arrival (about 20 minutes from now), so the on-my-way text is on screen at once. */
      if (st.flow && !st.flow.mapsArrival) st.flow.mapsArrival = addMinutes(nowHHMM(), 20);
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
      if (d && d.kind === 'text') { toast('PRACTICE — no text opened. On a route this opens Messages to ' + (d.phone || 'the number') + '.'); return; }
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
      /* truck-pick-1: a truck typed here for the held route's day also goes on his list and becomes that day's
         answer, so next time it is a button. */
      shift.truckDayDate = heldRouteDate() || '';
      shift.truckReturnTo = route.name === 'checkapp' ? 'checkapp' : 'start';
      saveShift();
      go('truck');
    },

    /* truck-pick-1: which of his trucks is coming. */
    'daytruck-pick': function (d) {
      if (!d.date || !d.truck) return;
      delete dayTruckChanging[d.date];
      if (window.HSF && HSF.shared && HSF.shared.pickDayTruck) HSF.shared.pickDayTruck(d.date, { truck_id: d.truck });
      render();
    },
    'daytruck-change': function (d) {
      if (!d.date) return;
      dayTruckChanging[d.date] = true;
      render();
    },
    'daytruck-other': function (d) {
      shift.truckPrevLabel = shift.truckConfirmedLabel || truckLabel();
      shift.truckChangeReason = '';
      shift.truckChangeImpact = '';
      shift.truckDayDate = d.date || heldRouteDate() || '';
      shift.truckReturnTo = route.name === 'checkapp' ? 'checkapp' : 'start';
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
      /* truck-pick-1: the typed truck goes on his list (capacity unknown until HSF knows) and is that day's answer.
         Practice adds and sends nothing. */
      var dayFor = shift.truckDayDate || '';
      var backTo = shift.truckReturnTo === 'checkapp' ? 'checkapp' : 'start';
      shift.truckDayDate = '';
      shift.truckReturnTo = '';
      if (dayFor && !practiceState.active && !previewMode() && window.HSF && HSF.shared && HSF.shared.pickDayTruck) {
        var tp = truckProfile();
        delete dayTruckChanging[dayFor];
        HSF.shared.pickDayTruck(dayFor, { new_truck: { year: tp.year, make: tp.make, model: tp.model, trim: tp.trim,
          cab_style: tp.cab, bed_description: tp.bed ? tp.bed + ' bed' : '', driver_notes: tp.notes,
          max_payload_note: tp.maxWeight ? 'Mose combined weight ' + tp.maxWeight : '' },
          note: 'Reason: ' + shift.truckChangeReason + '. Route impact: ' + shift.truckChangeImpact + '.' });
      }
      saveShift();
      toast('Truck updated — TRUCK CHANGE in Outbox');
      if (practiceState.active && practiceState.scenario === 'truckChange') {
        var st = shift.stops[0] || null;
        if (st) { finishPracticeScenario(st); return; }
      }
      go(backTo);
    },

    'toggle-start': function (d) {
      /* ONE-LOAD DAY (wood-at-barn-1): the "loaded" tick is the load, so the wood is asked first, on its own screen. */
      if (d.key === 'load' && !shift.startChecklist.load && loadWoodDue(1)) { go('loadwood/1/tick'); return; }
      /* A `today` item (wheelbarrow, strap, blower or broom) keeps the day it was ticked, so last night's tick is not this morning's. */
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
      /* NO WHEELBARROW, STRAP OR BLOWER/BROOM = NO ROUTE (owner 10/17, 10/24). Ticked fresh today. */
      if (!rdBarnGearOk() && !practiceState.active) { toast('Tick what is in your truck first'); go('start'); return; }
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
          rememberTap(s, 'ETA_SENT', sharedMirror('ETA_SENT', s, {
            told_eta: addMinutes(s.flow.mapsArrival, 5), maps_arrival: s.flow.mapsArrival }));
        }
        if (!stepGate(s).ok) { toast(stepGate(s).why || 'Send the ETA text first'); return; }
        if (s.flow.mapsArrival) s.plannedEta = addMinutes(s.flow.mapsArrival, 5);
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
        if (!s.flow.startedDriving) {
          s.flow.startedDrivingSaidAt = Date.now();
          rememberTap(s, 'STARTED_DRIVING', sharedMirror('STARTED_DRIVING', s, { at: nowHHMM() }));
        }
        s.flow.startedDriving = true;
        /* driver-parity-1: the drive page (Google Maps / Waze, "I'm parked") is the second half of this step. */
        if (s.flow.step === 'navigate' || s.flow.step === 'parked') s.flow.step = 'navigate';
      });
    },

    'flow-park': function (d) {
      withStop(d.id, function (s) {
        s.flow.parked = true;
        noteDriveGap(s);
        rememberTap(s, 'PARKED', sharedMirror('PARKED', s, { at: nowHHMM() }));
        /* Service clock starts here: parked, phone out, reviewing the order. */
        if (!s.flow.serviceStartedAt) s.flow.serviceStartedAt = Date.now();
        s.flow.step = 'card';
      });
    },

    /* ---- driver-redesign-1 actions: each one sets the same fields the old ticks set, then moves on ---- */

    /* D4 "Go to <name>": the moment he sets off is the STARTED_DRIVING fact (it used to wait for the ETA text).
       One customer at a time still applies first. */
    'rd-go': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      /* driver-parity-1: Go opens the stop on its arrival-time text. STARTED_DRIVING is said by the button that
         says the text went, as it was before the redesign (ETA_SENT, then STARTED_DRIVING). */
      var proceed = function () { go('stop/' + s.id); };
      var openElsewhere = openStopOtherThan(s.id);
      if (openElsewhere && !practiceState.active) { askAboutTheOpenCustomer(openElsewhere, 'the next customer', proceed); return; }
      if (s.status === 'PENDING' && stopIncomplete(s).length) {
        toast('Finish the stop card first: ' + stopIncomplete(s).join(', '));
        go('stopedit/' + s.id);
        return;
      }
      proceed();
    },

    /* D5 "I'm parked": driving (if not said yet), parked, the service clock, and the card read. */
    'rd-parked': function (d) {
      withStop(d.id, function (s) {
        if (routeDayAhead() && !shift.startedAt) { toast(notYetWords()); return; }
        /* Never skipped silently: no arrival-time text, no driving there (driver-parity-1). */
        /* Never skipped silently, in Practice too (practice-eta-1, owner 2026-10-21). */
        if (!s.flow.etaTextSent) { toast('Text ' + rdFirst(s) + ' your arrival time first'); return; }
        if (!s.flow.enoughWood && enoughWoodKnown(s)) s.flow.enoughWood = true;
        if (!s.flow.enoughWood) { toast('Say you have enough wood first'); return; }
        if (!s.flow.startedDriving) {
          s.flow.startedDriving = true;
          s.flow.startedDrivingSaidAt = Date.now();
          rememberTap(s, 'STARTED_DRIVING', sharedMirror('STARTED_DRIVING', s, { at: nowHHMM() }));
        }
        if (!s.flow.parked) {
          s.flow.parked = true;
          noteDriveGap(s);
          rememberTap(s, 'PARKED', sharedMirror('PARKED', s, { at: nowHHMM() }));
        }
        if (!s.flow.serviceStartedAt) s.flow.serviceStartedAt = Date.now();
        s.flow.cardReviewed = true;
        s.flow.step = woodDoorApplies(s) && !woodNorm(s.flow.woodDoor) ? 'wood'
          : s.flow.present === false ? 'absent' : (s.flow.present === true ? 'agenda' : 'door');
      });
    },

    /* NEVER STUCK (live-dispatch-1): one quiet tap past a step that waits on the customer, a photo or the video. */
    'rd-skip-step': function (d) {
      var s = getStop(d.id);
      if (!s || !RD_SKIPPABLE[d.step]) return;
      var kind = skipKind(d.step);
      var picked = RD_SKIP_REASONS[kind][0][0];
      openModal({
        title: d.step === 'navigate' || d.step === 'absent' ? 'Skip the text?' : 'Skip ' + RD_SKIPPABLE[d.step] + '?',
        bodyHtml: '<p>Say why. HSF sees it, and you keep going.</p>' +
          '<div class="rd-skip-reasons" data-skip-reasons="1">' + RD_SKIP_REASONS[kind].map(function (r, i) {
            return '<label class="rd-skip-opt"><input type="radio" name="skipWhy" value="' + esc(r[0]) + '"' + (i === 0 ? ' checked' : '') +
              '> ' + esc(r[1]) + '</label>'; }).join('') + '</div>' +
          '<label class="field"><span>Anything to add (optional)</span><input type="text" id="skipWords" autocomplete="off"></label>',
        confirmLabel: 'Skip and keep going',
        onConfirm: function () {
          var r = document.querySelector('input[name="skipWhy"]:checked');
          var code = r ? r.value : picked;
          var words = String((el('skipWords') || {}).value || '').trim();
          if (code === 'OTHER' && !words) { toast('Say why in a few words'); return; }
          recordSkip(s, d.step, code, words);
          if (d.step === 'navigate') {
            s.flow.etaTextSent = true;
            s.flow.etaSkipped = true;
            saveShift(); closeModal();
            Actions['start-driving']({ id: s.id });
            return;
          }
          if (d.step === 'absent') { s.flow.infoSufficient = true; s.flow.absentTextSent = true; }
          var seq = stepSequence(s), i = seq.indexOf(s.flow.step);
          if (i !== -1 && i < seq.length - 1) s.flow.step = seq[i + 1];
          saveShift(); closeModal(); render();
        }
      });
    },
    'rd-skip-call': function (d) {
      withStop(d.id, function (s) { recordSkip(s, 'CALL', 'OFFICE', ''); });
    },
    /* The office is in touch with this customer: no text owed, he just drives (STARTED_DRIVING, as always). */
    'rd-office-go': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      s.flow.etaTextSent = true;
      s.flow.etaSkipped = true;
      if (!s.flow.skipped) s.flow.skipped = {};
      s.flow.skipped.navigate = { code: 'OFFICE_CONTACT', words: s.officeContact || '', at: Date.now() };
      saveShift();
      Actions['start-driving']({ id: s.id });
    },

    /* START UNLOAD (live-dispatch-1): one tap, said once, for the speed report. Nothing else moves. */
    'rd-unload-start': function (d) {
      withStop(d.id, function (s) {
        if (s.flow.unloadStartedAt) return;
        s.flow.unloadStartedAt = Date.now();
        /* driver-undo-1: after a take-back, a new tap is a new fact, so its id carries the count of take-backs. */
        var un = Number(s.flow.unloadUndos) || 0;
        rememberTap(s, 'UNLOAD_STARTED', sharedMirror('UNLOAD_STARTED', s, { at: nowHHMM() },
          { eventId: milestoneEventId(s, un ? 'UNLOAD_STARTED_R' + un : 'UNLOAD_STARTED') }));
      });
    },

    /* ---- driver-undo-1: the ways back ---- */
    /* "I sent it" when it did not go: back to the arrival-time text, with a fresh time, so he can send it. */
    'rd-undo-eta': function (d) {
      withStop(d.id, function (s) {
        var f = s.flow;
        if (!f.etaTextSent) return;
        if (f.parked || undoLocked(s)) { toast('You are past that step'); return; }
        f.etaTextSent = false;
        f.etaSkipped = false;
        f.etaTextOpenedAt = null;
        f.mapsArrival = '';
        /* Practice says "a sample map time is filled in": after the take-back it is, again (practice-eta-1's 20 minutes). */
        if (practiceState.active) f.mapsArrival = addMinutes(nowHHMM(), 20);
        f.prearrivalText = null;
        if (f.skipped && f.skipped.navigate) delete f.skipped.navigate;
        f.step = 'navigate';
        recordUndo(s, 'ETA_SENT', d.why || 'NOT_SENT');
      });
      toast('Back to the text. Send it, then tap I sent it.');
    },
    /* "I'm parked" too soon: back to the drive page. The stop clock starts again on the next "I'm parked". */
    'rd-undo-parked': function (d) {
      withStop(d.id, function (s) {
        var f = s.flow;
        if (!f.parked) return;
        if (f.unloadStartedAt || undoLocked(s)) { toast('You are past that step'); return; }
        f.parked = false;
        f.serviceStartedAt = null;
        f.step = 'navigate';
        recordUndo(s, 'PARKED', 'NOT_PARKED');
      });
      toast('Undone. Tap I\u2019m parked when you are.');
    },
    'rd-undo-unload': function (d) {
      withStop(d.id, function (s) {
        var f = s.flow;
        if (!f.unloadStartedAt || undoLocked(s)) return;
        f.unloadStartedAt = null;
        f.unloadUndos = (Number(f.unloadUndos) || 0) + 1;
        recordUndo(s, 'UNLOAD_STARTED', 'NOT_UNLOADING');
      });
      toast('Undone');
    },

    /* CUSTOMER CANCELED OR REFUSED AT THE DOOR (live-dispatch-1). */
    'rd-doorcx-open': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      s.flow.doorCx = { outcome: '', code: '', after: '' };
      saveShift();
      go('doorcx/' + s.id);
    },
    'rd-doorcx-pick': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var c = s.flow.doorCx || (s.flow.doorCx = { outcome: '', code: '', after: '' });
      if (d.k === 'outcome') c.outcome = d.v;
      if (d.k === 'code') c.code = d.v;
      if (d.k === 'after') c.after = d.v;
      saveShift();
      render();
    },
    'rd-doorcx-confirm': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var c = s.flow.doorCx || {};
      var note = String(s.flow.cancelNote || '').trim();
      if (!c.outcome || !c.code || !c.after) { toast('Answer the three questions first'); return; }
      if (c.code === 'OTHER' && !note) { toast('Say why, in a few words'); return; }
      var first = rdFirst(s);
      openModal({
        title: 'Close this stop at $0?',
        bodyHtml: '<p>' + esc(first) + (c.outcome === 'REFUSED_AT_DOOR' ? ' refused the wood' : ' canceled') +
          '. HSF is told now. No payment, no review ask. ' + (c.after === 'yes' ? 'Load the wood back on your truck.' : 'The wood stays on your truck.') + '</p>',
        confirmLabel: 'Close this stop',
        danger: true,
        onConfirm: function () {
          var after = c.after === 'yes';
          cancelStop(s, after, note);
          sharedMirror('DOOR_CANCELED', s, { outcome: c.outcome, reason_code: c.code, reason: note, after_unload: after },
            { eventId: milestoneEventId(s, 'DOOR_CANCELED') });
          saveShift();
          closeModal();
          if (practiceState.active) { finishPracticeScenario(s); return; }
          toast(first + ': closed at $0. HSF has it.');
          go('stops');
        }
      });
    },

    'rd-moisture': function (d) {
      withStop(d.id, function (s) {
        s.flow.checks.moisture = true;
        s.flow.moistureDeclined = d.v === 'declined';
        rdAdvance(s);
      });
    },

    'agenda-said': function (d) {
      withStop(d.id, function (s) {
        var f = s.flow;
        var yes = d.v === 'yes';
        f.agendaSaid = yes ? 'YES' : 'NO';
        f.checks.agenda = yes;
        if (f.present === null || f.present === undefined) f.present = true;
        sharedMirror('NOTE', s, { kind: 'AGENDA_SAID', answer: f.agendaSaid, at: new Date().toISOString() },
          { eventId: milestoneEventId(s, 'AGENDA_SAID_' + f.agendaSaid) });
        rdAdvance(s);
      });
    },

    'rd-placement': function (d) {
      withStop(d.id, function (s) {
        s.flow.checks.placement = true;
        rdAdvance(s);
      });
    },

    'rd-count-adj': function (d) {
      withStop(d.id, function (s) {
        var sec = parseInt(d.sec, 10) || 0;
        if (!s.flow.countDraft || typeof s.flow.countDraft !== 'object') s.flow.countDraft = {};
        s.flow.countDraft[sec] = String(Math.max(0, rdCountValue(s, sec) + (parseInt(d.n, 10) || 0)));
      });
    },

    /* "420 stacked": the count goes in as one recorded load per section (what the server prices and books),
       delivered and neat are said, and DELIVERED leaves the phone (withStop -> maybeRecordDelivered). A count
       far from the target is told to the owners here, by the app. */
    'rd-count-done': function (d) {
      withStop(d.id, function (s) {
        var f = s.flow;
        var sections = s.pkg === 'CUSTOM' ? 1 : sectionCount(s);
        var total = 0, i;
        for (i = 0; i < sections; i++) {
          var n = rdCountValue(s, i);
          if (n <= 0) { toast('Count what you stacked first'); return; }
          total += n;
        }
        if (s.pkg === 'FRESHMAN' && total !== stopTargetCount(s, stdPk(s))) { toast('A Freshman is an exact count'); return; }
        for (i = 0; i < sections; i++) {
          var v = rdCountValue(s, i);
          var wl = (f.rdLoads && f.rdLoads[i]) || [];
          var wsum = wl.reduce(function (a, b) { return a + (Number(b) || 0); }, 0);
          /* Counted one wheelbarrow at a time: the loads are recorded as loads, the way the old counter kept them. */
          f.loads[i] = wl.length && wsum === v ? wl.slice() : [v];
          f.adj[i] = 0;
        }
        if (f.countDraft) f.countDraft = {};
        var finalBy = d.v === 'SPACE_FULL' && isFillStop(s) ? 'SPACE_FULL' : 'CUSTOMER_SAID_STOP';
        /* pay-wood-1: a custom stop whose revision knows two woods asks the wood NOW, after the final number and
           before any total. Nothing is final, delivered or sent until he taps one (rd-wood finishes it). */
        if (s.pkg === 'CUSTOM' && stopWoodMatters(s)) {
          if (f.woodChosen) f.woodPrev = woodNorm(s.woodType);
          f.customFinal = false;
          f.woodChosen = false;
          f.woodAsk = true;
          f.woodAskFinalBy = finalBy;
          f.spaceFullAsk = false;
          return;
        }
        rdFinishCount(s, finalBy, total);
      });
    },

    'rd-review-why': function (d) {
      withStop(d.id, function (s) { s.result.issue = String(d.v || '').trim(); });
    },
    'rd-review': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var r = s.result;
      /* driver-parity-1: "I asked" asks what happened next, "I didn't ask" asks why; only thanking a reviewer moves on. */
      if (d.v === 'already') { r.reviewOutcome = 'ALREADY REVIEWED'; r.reviewDetail = ''; }
      /* "They said they already left a review" (driver-flow-next-1): the customer's own word, kept as such. */
      else if (d.v === 'said') { r.reviewOutcome = 'ALREADY REVIEWED'; r.reviewDetail = 'CUSTOMER_SAID'; }
      else if (d.v === 'not') { r.reviewOutcome = 'NOT ASKED'; r.reviewDetail = ''; }
      else { r.reviewOutcome = 'ASKED'; r.reviewDetail = ''; }
      r.reviewAgreed = false;
      saveShift();
      if ((d.v === 'already' || d.v === 'said') && !rdReferralAskNow(s)) Actions['step-next']({ id: s.id });
      else render();
    },

    /* The last page's main button: leave the page the usual way (the payment milestone goes out on leaving
       payment, exactly as before), then the same FINISH STOP (COMPLETE, the service clock, the Done page). */
    'rd-finish': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var g = stepGate(s);
      if (!g.ok) { toast(g.why || 'Finish this step first'); return; }
      Actions['step-next']({ id: s.id });
      if (s.status === 'PENDING' && !s.reopened && s.flow.step === 'complete') Actions['finish-stop']({ id: s.id });
    },

    /* PREPARE FOR THE NEXT ROUTE, AFTER A CLOSED DAY (driver-walkthrough-fixes-1). The tap is the driver saying
       today is over: the shared layer may then replace today's closed route with the next one (it never does on
       its own on the same day, see replaceFinishedDayPlan), and Prepare opens on it. */
    'rd-next-route': function (d) {
      if (!window.HSF || !HSF.shared || !HSF.shared.sync) { toast('This phone is not set up yet'); return; }
      var want = d && d.date;
      toast('Getting your next route…');
      /* The close goes up first (the server offers the next route only once today's is closed), and a sync that is
         already running is waited for, a few times, never raced. */
      var tries = 0;
      var attempt = function () {
        tries++;
        HSF.shared.sync({ manual: false, nextAfterClose: true }).then(function (res) {
          if (want && heldRouteDate() === want) { go('checkapp'); return; }
          if (tries < 4 && (!res || res.error === 'BUSY' || res.action === 'UP_TO_DATE' || res.action === 'UPDATE_AVAILABLE')) {
            setTimeout(attempt, 1500); return;
          }
          toast('Could not get it yet. Try again when you have signal.'); render();
        }, function () { toast('Could not get it yet. Try again when you have signal.'); render(); });
      };
      Promise.resolve(HSF.shared.flushDayClose ? HSF.shared.flushDayClose() : null).catch(function () {}).then(attempt);
    },

    /* D14 "See my new route": take the update and look at the new list. */
    'rd-new-route': function () {
      if (window.HSF && HSF.shared && HSF.shared.acceptPending) HSF.shared.acceptPending();
      go('stops');
    },

    /* D3 "I'm ready": remembered for this route day, the phone check runs quietly, and Home says the rest. */
    'rd-ready': function () {
      var date = readinessDate();
      if (!routeTruthNow().hasRoute) { toast(routeMissingWords(routeTruthNow())); return; }
      if (!gearAll('night', date)) { toast('Tick all three first'); return; }
      var rec = gearRead() || {};
      rec.readyFor = heldRouteDate() || date;
      gearWrite(rec);
      Actions['run-app-check']();
      go('home');
    },

    /* "15 min": the arrival time is now + the minutes his map shows (driver-flow-next-1). */
    'rd-eta-min': function (d) {
      if (routeDayAhead() && !shift.startedAt) { toast(notYetWords()); return; }
      var n = parseInt(d.v, 10);
      if (!(n > 0)) return;
      withStop(d.id, function (s) {
        s.flow.mapsArrival = addMinutes(nowHHMM(), n);
      });
    },

    'rd-eta-sent': function (d) {
      withStop(d.id, function (s) {
        if (s.flow.etaTextSent) return;
        s.flow.etaTextSent = true;
        if (s.flow.mapsArrival) s.plannedEta = addMinutes(s.flow.mapsArrival, 5);
        rememberTap(s, 'ETA_SENT', sharedMirror('ETA_SENT', s, { told_eta: s.flow.mapsArrival ? addMinutes(s.flow.mapsArrival, 5) : null,
          maps_arrival: s.flow.mapsArrival }));
      });
      toast('Recorded');
    },

    /* ---- driver-parity-1 actions ---- */

    /* "Text <name>": the prepared arrival-time text, copied and opened in the texting app addressed to them. Opening
       it is not sending it; "I sent it. Start driving" is what records ETA_SENT (the old rule). */
    'rd-eta-text': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      if (routeDayAhead() && !shift.startedAt) { toast(notYetWords()); return; }
      textBoundTextarea('stop.' + s.id + '.flow.prearrivalText', s.id, 'ETA');
      if (!s.flow.etaTextOpenedAt) s.flow.etaTextOpenedAt = Date.now();
      saveShift();
      render();
    },

    /* One wheelbarrow at a time: this load's pieces are added to the running count. */
    /* Referrals (owner 2026-10-20). */
    /* The answer at the door (yes / no, and who they named), then, after pulling away, the note being sent. Each is a
       NOTE event (REFERRAL_ASK); the newest is the one the office reads (doorAskRead). */
    'rd-referral': function (d) {
      withStop(d.id, function (s) {
        var f = s.flow;
        var atDoor = d.v === 'yes' || (d.v === 'no' && f.step === 'review');
        var answer = d.v === 'sent' ? 'SENT' : (d.v === 'yes' ? 'YES' : 'NO');
        f.referralAnswer = answer;
        f.referralAnsweredAt = Date.now();
        var who = String(f.referralWho || '').trim();
        sharedMirror('NOTE', s, { kind: 'REFERRAL_ASK', answer: answer === 'NO' ? 'NO' : 'YES', sent: answer === 'SENT',
          asked: f.present !== false, who: who || null, friend_phone: answer !== 'NO' && who ? rdReferralPhone(s) : null,
          prior_review: rdKnownReviewed(s) ? 'ON_FILE' : null, at: new Date(f.referralAnsweredAt).toISOString() },
          { eventId: milestoneEventId(s, answer === 'SENT' ? 'REFERRAL_SENT' : 'REFERRAL') });
        /* referral-any-1: a referral answered before the review stays on the review step for the review answer. */
        if (atDoor && f.step === 'review' && stepGate(s).ok) rdAdvance(s);
      });
    },
    /* THEY ALREADY REVIEWED, A REFERRAL INSTEAD (review-ref-1): one tap answers both. The review is recorded as ALREADY
       REVIEWED with detail ON_FILE (HSF knew; the customer was thanked, not asked), then the referral answer goes the
       usual way (rd-referral: the REFERRAL_ASK note, and on to the next page). */
    'rd-reviewed-referral': function (d) {
      var s = getStop(d.id);
      if (!s || !rdKnownReviewed(s)) return;
      s.result.reviewOutcome = 'ALREADY REVIEWED';
      s.result.reviewDetail = 'ON_FILE';
      s.result.reviewAgreed = false;
      saveShift();
      Actions['rd-referral']({ id: s.id, v: d.v === 'yes' ? 'yes' : 'no' });
    },
    /* "They say they never left a review" (review-ref-1): the match was wrong for this customer. The ordinary review ask
       comes back for this stop, and HSF is told (a NOTE the office can see), so the name match can be corrected. */
    'rd-prior-review-wrong': function (d) {
      withStop(d.id, function (s) {
        if (s.flow.priorReviewWrong) return;
        s.flow.priorReviewWrong = true;
        if (s.result.reviewDetail === 'ON_FILE') { s.result.reviewOutcome = ''; s.result.reviewDetail = ''; }
        sharedMirror('NOTE', s, { kind: 'PRIOR_REVIEW_DENIED', source: (s.priorReview && s.priorReview.source) || null,
          basis: (s.priorReview && s.priorReview.basis) || (s.reviewStatus === 'ALREADY' ? 'ORDER' : null),
          review_date: (s.priorReview && s.priorReview.reviewDate) || null, at: new Date().toISOString() },
          { eventId: milestoneEventId(s, 'PRIOR_REVIEW_DENIED') });
      });
    },
    /* "I asked for a referral" (referral-any-1): on opens what they said; "I didn't ask for a referral" takes it back. */
    'rd-referral-asked': function (d) {
      withStop(d.id, function (s) {
        if (s.flow.referralAnswer) return;
        s.flow.referralAsked = d.v !== 'off';
      });
    },
    /* Our info in the thank-you, on or off (referral-any-1). With no answer recorded, ticking it records the yes the
       label says, the same REFERRAL_ASK note as at the door. The text follows: rebuilt when he has not edited it,
       otherwise only our lines are added or taken out. */
    'rd-referral-include': function (d) {
      withStop(d.id, function (s) {
        var f = s.flow;
        if (!rdReferralIncludeOffered(s)) return;
        var before = composeThankYou(s);
        var wasOn = rdReferralIncluded(s);
        if (!wasOn && !f.referralAnswer) {
          f.referralAnswer = 'YES';
          f.referralAnsweredAt = Date.now();
          var who = String(f.referralWho || '').trim();
          sharedMirror('NOTE', s, { kind: 'REFERRAL_ASK', answer: 'YES', sent: false, asked: true, who: who || null,
            friend_phone: who ? rdReferralPhone(s) : null, via: 'THANK_YOU_PAGE', at: new Date(f.referralAnsweredAt).toISOString() },
            { eventId: milestoneEventId(s, 'REFERRAL') });
        }
        f.referralInclude = !wasOn;
        var t = f.thankYouText;
        if (t === null || t === undefined || t === before) { f.thankYouText = null; return; }
        var block = SOP.MESSAGES.referralShareLines().join('\n\n');
        if (wasOn) {
          f.thankYouText = t.replace('\n\n' + block, '').replace(block, '');
        } else if (t.indexOf(block) === -1) {
          var lead = t.indexOf('\n\nThank you for being willing to leave a review.');
          f.thankYouText = lead !== -1 ? t.slice(0, lead) + '\n\n' + block + t.slice(lead) : t.replace(/\s+$/, '') + '\n\n' + block;
        }
      });
    },
    'rd-referral-text': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      textBoundTextarea('stop.' + s.id + '.flow.referralText', s.id, 'REFERRAL');
      if (!s.flow.referralTextOpenedAt) s.flow.referralTextOpenedAt = Date.now();
      saveShift();
      render();
    },
    'rd-referral-copy': function (d) { copyBoundTextarea('stop.' + d.id + '.flow.referralText', d.id, 'referral'); },

    /* One tap when what he saw is exactly what is owed (the amount field above it stays for anything else). */
    'rd-pay-exact': function (d) {
      withStop(d.id, function (s) { s.result.amountCollected = money(fromCents(stopDueCents(s))); });
    },

    'rd-count-load': function (d) {
      var sec = parseInt(d.sec, 10) || 0;
      var inp = document.getElementById('rdload-' + d.id + '-' + sec);
      var n = inp ? parseInt(inp.value, 10) : NaN;
      if (!isFinite(n) || n <= 0) { toast('Type how many are in this wheelbarrow'); return; }
      withStop(d.id, function (s) {
        var f = s.flow;
        if (!f.countDraft || typeof f.countDraft !== 'object') f.countDraft = {};
        f.countDraft[sec] = String(rdCountValue(s, sec) + n);
        if (!f.rdLoads || typeof f.rdLoads !== 'object') f.rdLoads = {};
        if (!Array.isArray(f.rdLoads[sec])) f.rdLoads[sec] = [];
        f.rdLoads[sec].push(n);
      });
    },

    'rd-shown': function (d) {
      withStop(d.id, function (s) {
        s.flow.checks.shown = true;
        stepAutoAdvance(s, 'shown');
      });
    },

    /* The after photo to the owner from the share sheet (Messages, with the owner's thread). */
    'rd-photo-send': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      var file = rdPhotoFiles[s.id];
      if (practiceState.active) { toast('PRACTICE: nothing sent. On a route this opens the share sheet with the photo.'); return; }
      if (!rdCanShareFile(file)) { toast('Text it to the owner from your phone, then tap I texted it.'); return; }
      navigator.share({ files: [file], text: 'After photo: ' + (s.name || 'stop') }).then(function () {
        withStop(s.id, function (st) { rdMarkPhotoSent(st); });
      }, function () { /* the driver closed the sheet: nothing was sent */ });
    },
    'rd-photo-sent': function (d) {
      withStop(d.id, function (s) { rdMarkPhotoSent(s); });
    },

    /* pay-later-1: the pay link text, opened in Messages to the customer, and "I sent the pay link". */
    'rd-pay-link-text': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      textBoundTextarea('stop.' + s.id + '.flow.payLinkText', s.id, 'PAY_LINK');
      if (!s.flow.payLinkOpenedAt) { s.flow.payLinkOpenedAt = Date.now(); saveShift(); }
    },
    'rd-pay-link-sent': function (d) {
      withStop(d.id, function (s) {
        if (s.flow.payLinkSentAt) return;
        s.flow.payLinkSentAt = Date.now();
        var methods = payLinkMethods();
        sharedMirror('NOTE', s, { kind: 'PAY_LINK_SENT', payment_state: 'PAY_LATER', methods: methods,
          owed_cents: stopDueCents(s), at: new Date(s.flow.payLinkSentAt).toISOString() }, { eventId: milestoneEventId(s, 'PAY_LINK') });
      });
    },
    /* pay-later-1: the review link text under the thank-you. */
    'rd-review-link-text': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      textBoundTextarea('stop.' + s.id + '.flow.reviewLinkText', s.id, 'REVIEW_LINK');
    },
    'rd-review-link-copy': function (d) {
      copyBoundTextarea('stop.' + d.id + '.flow.reviewLinkText', d.id, 'review link');
    },
    'rd-review-link-sent': function (d) {
      withStop(d.id, function (s) {
        s.flow.reviewLinkSent = !s.flow.reviewLinkSent;
        /* The link went from his phone: Lyle's queue owes no second one (money-texts reviewLinkFacts reads LINK_SENT). */
        if (s.flow.reviewLinkSent && !s.flow.reviewLinkSentAt) {
          s.flow.reviewLinkSentAt = Date.now();
          sharedMirror('NOTE', s, { kind: 'LINK_SENT', via: 'REVIEW_LINK_TEXT', at: new Date(s.flow.reviewLinkSentAt).toISOString() },
            { eventId: milestoneEventId(s, 'REVIEW_LINK') });
        }
      });
    },
    /* pay-later-1: one tap sends the Zelle or Venmo code; no share sheet on this phone opens it full screen instead. */
    'rd-pay-qr': function (d) {
      var s = d.id ? getStop(d.id) : null;
      var k = d.v === 'zelle' ? 'zelle' : 'venmo';
      if (practiceState.active) { toast('PRACTICE: nothing sent. On a route this opens your texting app with the code.'); return; }
      var file = payQrFiles[k];
      var showIt = function () {
        Actions['qt-qrshow']({ id: d.id, v: k });
        toast('Take a screenshot of the code and text it to them.');
      };
      if (!rdCanShareFile(file)) { payQrPreload(); showIt(); return; }
      navigator.share({ files: [file], text: payQrWords(s, k) }).catch(function (e) {
        /* He closed the sheet: nothing sent. The phone refused to share: the code, full screen, instead. */
        if (!e || e.name !== 'AbortError') showIt();
      });
    },
    'goto-referrals': function () { myRefsSheet(); },
    'goto-paycodes': function () {
      payQrPreload();
      var s = lastUnpaidStop();
      openSheet('Send a payment code',
        (s ? '<p class="small">For ' + esc(s.name || 'the customer') + ': ' + esc(custDollars(stopDueCents(s))) + ' owed.</p>' : '') +
        (zelleRecipient() ? btn('SEND THE ZELLE CODE', 'rd-pay-qr', 'btn--dark btn--big', { id: s ? s.id : '', v: 'zelle' }) : '') +
        btn('SEND THE VENMO CODE', 'rd-pay-qr', 'btn--dark btn--big', { id: s ? s.id : '', v: 'venmo' }) +
        '<p class="small muted center" style="margin-top:8px">We prefer cash. Send a code when the customer asks for Zelle or Venmo.</p>');
    },

    'rd-thanks-text': function (d) {
      var s = getStop(d.id);
      if (!s) return;
      textBoundTextarea('stop.' + s.id + '.flow.thankYouText', s.id, 'THANK_YOU');
      if (!s.flow.thankYouOpenedAt) s.flow.thankYouOpenedAt = Date.now();
      saveShift();
    },

    /* Practice result (owner 2026-10-20): the score is shown before anything else. */
    'practice-again': function () {
      var key = practiceState.scenario;
      if (key && SCENARIOS[key]) Actions['practice-start']({ scenario: key });
      else Actions['goto-practicehub']();
    },

    'goto-help': function () { go('help'); },
    'goto-eta': function (d) { go('eta/' + d.id); },
    'goto-mytruck': function () { go('mytruck'); },
    'goto-stopcard': function (d) { go('stopcard/' + d.id); },
    'texting-pick': function () { rdPickTexting(); },
    'texting-set': function (d) {
      settings.textingApp = d.v;
      saveSettings();
      closeModal();
      render();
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
        /* Saying the agenda to someone is the answer to "is the customer here?" (driver-redesign-1: that
           question is no longer its own page; "<name> isn't here" on the agenda page is the other answer). */
        if (s.flow.step === 'agenda' && s.flow.present === null) s.flow.present = true;
        if (s.flow.step === 'payment' && tipAskNow(s)) {
          /* More cash than is owed: one question first (driver-close-1), then on. */
          s.flow.tipAsk = true;
          return;
        }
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

    /* THE TIP ANSWER (driver-close-1). Yes: the difference is the tip and the amount is what is owed, whatever the tip
       box held, so it is counted once. No: the amount stands and the owner sees it. Either way the same amount is not
       asked about again, and the step goes on exactly as Next would have. */
    'tip-extra-yes': function (d) {
      withStop(d.id, function (s) {
        if (!tipAskApplies(s)) { s.flow.tipAsk = false; return; }
        var col = toCents(parseMoney(s.result.amountCollected)), due = stopDueCents(s);
        s.result.amountCollected = money(fromCents(due));
        s.result.tipAmount = money(fromCents(col - due));
        s.flow.tipAskedFor = due;
        s.flow.tipAnswer = 'YES';
        s.flow.tipAsk = false;
      });
      Actions['step-next'](d);
    },
    'tip-extra-no': function (d) {
      withStop(d.id, function (s) {
        s.flow.tipAskedFor = toCents(parseMoney(s.result.amountCollected));
        s.flow.tipAnswer = 'NO';
        s.flow.tipAsk = false;
      });
      Actions['step-next'](d);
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
          rememberTap(s, 'ETA_SENT', sharedMirror('ETA_SENT', s, {
            told_eta: s.flow.mapsArrival ? addMinutes(s.flow.mapsArrival, 5) : null,
            maps_arrival: s.flow.mapsArrival }));
        }
        /* THE THANK-YOU TO A CUSTOMER WHO ALREADY REVIEWED CARRIES OUR INFO TO SHARE (driver-flow-next-1): sending it
           is the referral note going out, recorded the way "I sent our information" is (NOTE REFERRAL_ASK, sent), with
           the answer he got at the door kept. */
        /* referral-any-1: so does a thank-you carrying our info because they said yes to referring friends. */
        /* THE DRIVER ASKED HOW THEY WOULD LIKE TO PAY (pay-later-1): his thank-you carried the payment ask. The money
           texts count it as the first ask, so Lyle's reminder comes two days later instead of a second text today. */
        if (d.key === 'thankYouSent' && s.flow.thankYouSent && payAskDue(s) && !s.flow.payAskSentAt &&
            payAskIn(s.flow.thankYouText === null || s.flow.thankYouText === undefined ? composeThankYou(s) : s.flow.thankYouText)) {
          s.flow.payAskSentAt = Date.now();
          sharedMirror('NOTE', s, { kind: 'PAY_ASK_SENT', pay_later: isPayLater(s), owed_cents: stopDueCents(s),
            via: 'THANK_YOU', at: new Date(s.flow.payAskSentAt).toISOString() }, { eventId: milestoneEventId(s, 'PAY_ASK') });
        }
        if (d.key === 'thankYouSent' && s.flow.thankYouSent && (rdReviewedThanks(s) || rdReferralIncluded(s)) && !s.flow.referralShareSentAt) {
          s.flow.referralShareSentAt = Date.now();
          var who0 = String(s.flow.referralWho || '').trim();
          sharedMirror('NOTE', s, { kind: 'REFERRAL_ASK', answer: s.flow.referralAnswer === 'NO' ? 'NO' : 'YES', sent: true,
            asked: true, who: who0 || null, via: 'THANK_YOU', at: new Date(s.flow.referralShareSentAt).toISOString() },
            { eventId: milestoneEventId(s, 'REFERRAL_SENT') });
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
          /* price-calc-1: the target in the stop's own wood (stdPk); it read the phone's normal-wood Settings, so a
             secondary Sophomore counted 53 against 70 was sent back to recheck. */
          var target = stopTargetCount(s, stdPk(s));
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
          /* The server closes the stop too (live-dispatch-1): it used to hear only an ORDER_CHANGE, so the stop stayed
             open on HSF's side until somebody canceled the order by hand. */
          sharedMirror('DOOR_CANCELED', s, { outcome: 'CANCELED_AT_DOOR', reason_code: 'OTHER',
            reason: String(s.flow.cancelNote || '').trim() || (after ? 'Canceled after unloading began' : 'Canceled before unloading'),
            after_unload: after }, { eventId: milestoneEventId(s, 'DOOR_CANCELED') });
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

    /* extra-work-hourly-1: the timer and the typed minutes. */
    'xw-start': function (d) {
      withStop(d.id, function (s) {
        s.flow.extraStartedAt = Date.now(); s.flow.extraStoppedAt = null;
        s.flow.extraMinutes = null; s.flow.extraTyping = false; s.flow.extraTyped = '';
      });
    },
    'xw-stop': function (d) {
      withStop(d.id, function (s) {
        if (!extraTimerRunning(s)) return;
        var now = Date.now();
        s.flow.extraStoppedAt = now;
        s.flow.extraMinutes = Math.max(1, Math.round((now - Number(s.flow.extraStartedAt)) / 60000));
        s.flow.extraSource = 'TIMER';
      });
    },
    'xw-type': function (d) {
      withStop(d.id, function (s) {
        if (extraTimerRunning(s)) { s.flow.extraStoppedAt = Date.now(); }
        s.flow.extraTyping = true;
        if (!String(s.flow.extraTyped || '').trim() && stopExtraMinutes(s) !== null) s.flow.extraTyped = String(stopExtraMinutes(s));
      });
    },
    /* split-pay-1: paid two ways. Nothing typed is lost; the cash and Venmo lines start empty. */
    'pay-split': function (d) {
      withStop(d.id, function (s) {
        s.result.payMethod = 'SPLIT'; s.result.payLater = false; s.flow.payCodeDone = true;
        if (s.flow.payCodeFilled != null && String(s.result.amountCollected || '') === String(s.flow.payCodeFilled)) s.result.amountCollected = '';
        splitSyncAmount(s);
      });
    },
    'pay-method': function (d) {
      /* A Venmo or Zelle pick opens its code at once (round 2). */
      withStop(d.id, function (s) { s.result.payMethod = d.v; s.result.payLater = false; s.flow.payCodeDone = false; });
    },
    /* CUSTOMER NOT HOME / WILL PAY LATER (pay-later-1): UNPAID, with the reason. Nothing typed, nothing to confirm. */
    'pay-later': function (d) {
      withStop(d.id, function (s) {
        s.result.payMethod = 'UNPAID'; s.result.payLater = true; s.flow.payCodeDone = false;
        /* A rebuilt thank-you carries the payment ask; an edited one is his and stays. */
        if (s.flow.thankYouText !== null && s.flow.thankYouText !== undefined && !payAskIn(s.flow.thankYouText)) s.flow.thankYouText = null;
      });
    },
    /* "Paying another way?" / Change: the five choices again, and the order's method is not picked again by itself.
       Nothing he typed is cleared; what "Paid, continue" filled in for the code is (it said that code's payment came
       through, which a change of method takes back), so cash asks "I have the $X" again. */
    'pay-method-change': function (d) {
      withStop(d.id, function (s) {
        var r = s.result, f = s.flow;
        if (f.payCodeFilled != null && String(r.amountCollected || '') === String(f.payCodeFilled)) r.amountCollected = '';
        if (f.payCodeZelle) r.zelleNameConfirmed = false;
        f.payCodeFilled = null; f.payCodeZelle = false;
        r.payMethod = ''; r.payLater = false; f.payAutoSkip = true; f.payCodeDone = false;
      });
    },
    /* PAID, CONTINUE (round 2): what the code screen showed is what arrived (the amount, and for Zelle the recipient it
       showed as HSF's LLC); back on the payment page with the payer's name to type and the payment to say. */
    'pay-code-paid': function (d) {
      withStop(d.id, function (s) {
        var r = s.result;
        if (String(r.amountCollected || '').trim() === '' && stopDueCents(s) > 0) {
          r.amountCollected = money(fromCents(stopDueCents(s)));
          s.flow.payCodeFilled = r.amountCollected;
        }
        if (r.payMethod === 'ZELLE' && !r.zelleNameConfirmed) { r.zelleNameConfirmed = true; s.flow.payCodeZelle = true; }
        s.flow.payCodeDone = true;
      });
    },
    'pay-code-again': function (d) {
      withStop(d.id, function (s) { s.flow.payCodeDone = false; });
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
      /* No stop completes on cash with no amount (driver-walkthrough-fixes-1), whatever page it is finished from. */
      if (cashAmountMissing(s)) {
        toast('Say how much cash you have first');
        withStop(s.id, function (st) { st.flow.step = 'payment'; });
        return;
      }
      /* No stop with extra work by the hour finishes without its time (extra-work-hourly-1): that is the $39. */
      if (extraWorkNeedsTime(s)) {
        toast(extraTimerRunning(s) ? 'Stop the extra-work timer first' : 'Time the extra work first');
        withStop(s.id, function (st) { st.flow.step = 'extrawork'; });
        return;
      }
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
      sharedMirror('COMPLETE', s, completeEventPayload(s));
      if (String(s.result.issue || '').trim()) {
        sharedMirror('EXCEPTION', s, { severity: 'WARN', type: 'DRIVER_ISSUE', message: String(s.result.issue).trim() });
      }
      /* Stamped above, before the COMPLETE payload read it. Left as a comment
         rather than a duplicate assignment so the ordering stays deliberate. */
      saveShift();
      if (practiceState.active) { finishPracticeScenario(s); return; }
      if (!s.timingRecorded) { recordTiming(s); s.timingRecorded = true; saveShift(); }
      /* DIDN'T PAY TELLS THE OWNERS ITSELF (design D11): the driver types nothing. The PAYMENT milestone already
         says UNPAID; this is the note the owners act on, the same kind as a driver's own issue. */
      /* pay-later-1: "will pay later" is not a problem to raise (owner 2026-11-07); the Operator shows it as awaiting
         payment, and Lyle is asked to follow up only if nothing comes in within 24 hours. */
      if (s.result.payMethod === 'UNPAID' && paymentDue(s) && !isPayLater(s) && !s.flow.unpaidNoteSentAt) {
        s.flow.unpaidNoteSentAt = Date.now();
        sharedMirror('EXCEPTION', s, { severity: 'WARN', type: 'DRIVER_ISSUE',
          message: 'Did not pay at the door: $' + money(fromCents(stopDueCents(s))) + ' still owed.' });
        saveShift();
      }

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

      /* D13: the Done page says what is next. The COMPLETE message above is kept in the Outbox as a record;
         it is never again a "required message" the driver is chased for (owner 2026-10-18). */
      /* STRAIGHT TO THE NEXT CUSTOMER (driver-flow-next-1, owner Sun 2026-10-25). With a next customer on this load and
         nobody else left part way, finishing opens that customer's one page: the address, his map app, and the
         on-my-way text. The line "<name> is done" and the stop update for the owner ride on top of it. A reload, the
         end of the day, or another customer still open keeps the Done page, which says what is next. */
      var nx = nextPendingStop();
      if (nx && !reloadDue() && !openStopOtherThan(nx.id)) {
        rdJustDone = { id: s.id, next: nx.id };
        go('stop/' + nx.id);
        return;
      }
      go('done/' + s.id);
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

    /* The wood the driver says he stacked on a custom stop (wood-type-1; pay-wood-1: asked after the final count).
       Recorded on the stop (woodType, sent with the count) and, when it differs from the order or the load, as a
       NOTE event, so the owner sees it. Then the count is final and the stop moves on to the total. */
    'rd-wood': function (d) {
      var v = String(d.v || '').toUpperCase();
      if (v !== 'MEXICAN' && v !== 'NORMAL') return;
      withStop(d.id, function (s) {
        var f = s.flow;
        var before = loadWoodOf(stopLoad(s)) || approvedWoodOf(s);
        s.woodType = v;
        f.woodChosen = true;
        f.woodPrev = v;
        s.bvDismissed = false;
        if (v !== before && s.sharedStopId) {
          sharedMirror('NOTE', s, { kind: 'WOOD_AT_DOOR', wood_type: v, ordered_wood_type: before,
            message: 'Driver says this is ' + WOOD_WORDS[v] + ' (' + (loadWoodOf(stopLoad(s)) ? 'his truck had ' : 'order said ') +
              WOOD_WORDS[before] + ').' },
            { eventId: milestoneEventId(s, 'WOOD_' + v) });
        }
        if (f.woodAsk && s.pkg === 'CUSTOM' && rdCountTotal(s) > 0) rdFinishCount(s, f.woodAskFinalBy || 'CUSTOMER_SAID_STOP');
      });
    },
    /* wood-early-1: "Which wood are you stacking?" answered at the door. Every piece target follows it from here. */
    'rd-wood-door': function (d) {
      var v = woodNorm(d.v);
      if (!v) return;
      withStop(d.id, function (s) {
        var f = s.flow;
        var before = loadWoodOf(stopLoad(s)) || approvedWoodOf(s);
        f.woodDoor = v;
        f.woodDoorAt = new Date().toISOString();
        s.bvDismissed = false;
        if (s.sharedStopId) {
          sharedMirror('NOTE', s, { kind: 'WOOD_AT_DOOR', stage: 'BEFORE_STACKING', wood_type: v, ordered_wood_type: before,
            message: 'Driver is stacking ' + WOOD_WORDS[v].toLowerCase() + (v === before ? '.' : ' (' +
              (loadWoodOf(stopLoad(s)) ? 'his truck had ' : 'order said ') + WOOD_WORDS[before].toLowerCase() + ').'),
            at: f.woodDoorAt },
            { eventId: milestoneEventId(s, 'WOOD_DOOR_' + v) });
        }
        if (f.step === 'wood') f.step = f.present === false ? 'absent' : (f.present === true ? 'agenda' : 'door');
      });
    },
    /* "Fix the count": back to the counter, nothing final. */
    'rd-wood-back': function (d) {
      withStop(d.id, function (s) { s.flow.woodAsk = false; });
    },
    'rd-wood-change': function (d) {
      withStop(d.id, function (s) { if (!s.flow.customFinal) s.flow.woodChosen = false; });
    },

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
          fb: zelleRecipient() ? 'Recipient: ' + esc(zelleRecipient()) + ' (NOT our phone number)' + ' · shows as ' + esc(ZELLE_BUSINESS_NAME) : '' }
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

    'prearrival-copy': function (d) {
      copyBoundTextarea('stop.' + d.id + '.flow.prearrivalText', d.id, 'prearrival');
      var s = getStop(d.id);
      if (s && !s.flow.etaTextCopiedAt) { s.flow.etaTextCopiedAt = Date.now(); saveShift(); }
      toast('Copied');
    },
    'prearrival-text': function (d) {
      textBoundTextarea('stop.' + d.id + '.flow.prearrivalText', d.id, 'ETA');
    },
    'prearrival-reset': function (d) {
      withStop(d.id, function (s) { s.flow.prearrivalText = null; });
    },

    'thanks-reset': function (d) {
      withStop(d.id, function (s) { s.flow.thankYouText = null; });
    },

    'thanks-copy': function (d) {
      copyBoundTextarea('stop.' + d.id + '.flow.thankYouText', d.id, 'thanks');
      var s = getStop(d.id);
      if (s && !s.flow.thankYouCopiedAt) { s.flow.thankYouCopiedAt = Date.now(); saveShift(); }
    },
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
          '<p class="small muted">Only answer YES if you watched it actually send.</p>',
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

    'copy-zelle': function () { copyText(zelleRecipient()); },
    'copy-reviewlink': function () { copyText(settings.reviewLink); },

    'calc-dumped': function () {
      shift.calcDumped = !shift.calcDumped;
      saveShift();
      render();
    },
    /* wood-practice-1: the custom counter's wood; the counts and the total follow it. */
    'calc-wood': function (d) {
      var v = woodNorm(d.v);
      if (!v) return;
      shift.calcWood = v;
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
          title: 'Not yet. There is unfinished work',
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
  function recordReturn(kind, label, quiet) {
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
    if (quiet) return;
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
    return !!img && !!img.matches && img.matches(ZOOM_IMG_SEL) && !img.closest('#zoomView') && !img.hasAttribute('data-photo-pending') &&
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
    var onClose = null;
    function open(html, label, kind, closed) {
      ensure();
      onClose = closed || null;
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
      if (onClose) { try { onClose(); } catch (e) { /* a courtesy */ } onClose = null; }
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
    var fig = img.closest ? img.closest('figure.qr, .refphoto, .rd-photo') : null;
    var capEl = fig ? fig.querySelector('figcaption, .refphoto-cap') : null;
    if (capEl) cap = (capEl.textContent || '').trim();
    Zoom.open('<img class="zoom-img' + (qr ? ' zoom-img--qr' : '') + '" src="' + esc(img.getAttribute('src') || '') +
      '" alt="' + esc(alt) + '">' + (cap ? '<p class="zoom-cap">' + esc(cap) + '</p>' : ''), alt, qr ? 'qr' : 'img');
  }

  /* =============================================================
     SHOW CUSTOMER (driver-parity-1, owner 2026-10-20)

     One small button on every stop page opens what a driver shows a customer: their order, each package's photo
     (how big a package is) and every code in the app (review, Venmo, Zelle). A chosen one fills the phone on a
     pure white page with only the picture and its caption: no instructions, no buttons, a tap anywhere closes it.
     Like the viewer, none of this is a data-act: looking records nothing.

     Brightness: a web page cannot raise it. The native shell has no screen-brightness plugin yet
     (native/package.json), so the call below only works once one is added in the next native build
     (for example @capacitor-community/screen-brightness exposing ScreenBrightness.setBrightness); until then the
     white page is the brightest the app can make it.
     ============================================================= */
  function rdMaterials() {
    var pk = settings.packages || {};
    var cnt = function (k) { return pk[k] && pk[k].count ? pk[k].count : ''; };
    return [
      { key: 'pkg-FRESHMAN', label: 'Freshman photo', img: './assets/img/ref-freshman.jpg',
        cap: 'FRESHMAN' + (cnt('FRESHMAN') ? ' · ' + cnt('FRESHMAN') + ' PIECES' : '') },
      { key: 'pkg-SOPHOMORE', label: 'Sophomore photo', img: './assets/img/ref-sophomore.jpg',
        cap: 'SOPHOMORE' + (cnt('SOPHOMORE') ? ' · ABOUT ' + cnt('SOPHOMORE') + ' PIECES' : '') },
      { key: 'pkg-JUNIOR', label: 'Junior photo (a Senior is three of these)', img: './assets/img/ref-junior.jpg',
        cap: 'JUNIOR' + (cnt('JUNIOR') ? ' · ABOUT ' + cnt('JUNIOR') + ' PIECES' : '') },
      { key: 'qr-review', label: 'Google review code', img: './assets/img/qr-google-review.png', cap: 'SCAN TO LEAVE A GOOGLE REVIEW', qr: true },
      { key: 'qr-venmo', label: 'Venmo code', img: './assets/img/qr-venmo.png', cap: 'SCAN TO PAY WITH VENMO', qr: true },
      { key: 'qr-zelle', label: 'Zelle code', img: './assets/img/qr-zelle.png', cap: 'SCAN TO PAY WITH ZELLE', qr: true }
    ];
  }
  function rdShowCustomerSheet(stopId) {
    var s = stopId ? getStop(stopId) : null;
    var rows = (s ? '<button type="button" class="btn rd-row" data-show-material="order" data-id="' + esc(s.id) +
      '"><span class="rd-row-txt">Their order</span></button>' : '') +
      rdMaterials().map(function (m) {
        return '<button type="button" class="btn rd-row rd-mat" data-show-material="' + esc(m.key) + '">' +
          '<span class="rd-mat-thumb" aria-hidden="true" style="background-image:url(' + m.img + ')"></span>' +
          '<span class="rd-row-txt">' + esc(m.label) + '</span></button>';
      }).join('');
    openSheet('Show customer', '<div class="rd-list" data-materials="1">' + rows + '</div>' +
      '<p class="rd-sub small">Tap one. It fills the screen for them. Tap anywhere to close it.</p>');
  }
  var rdBright = { prev: null };
  function rdBrightUp() {
    try {
      var p = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ScreenBrightness;
      if (!p || !p.setBrightness) return;
      if (p.getBrightness) p.getBrightness().then(function (r) { rdBright.prev = r && typeof r.brightness === 'number' ? r.brightness : null; }, function () {});
      p.setBrightness({ brightness: 1.0 }).then(null, function () {});
    } catch (e) { /* brightness is a courtesy */ }
  }
  function rdBrightBack() {
    try {
      var p = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.ScreenBrightness;
      if (!p || !p.setBrightness) return;
      p.setBrightness({ brightness: rdBright.prev === null ? -1 : rdBright.prev }).then(null, function () {});
    } catch (e) { /* brightness is a courtesy */ }
  }
  function rdShowMaterial(key, stopId) {
    closeModal();
    if (key === 'order') { zoomOrder(getStop(stopId)); return; }
    var m = rdMaterials().filter(function (x) { return x.key === key; })[0];
    if (!m) return;
    rdBrightUp();
    Zoom.open('<img class="zoom-img zoom-img--customer' + (m.qr ? ' zoom-img--qrc' : '') + '" src="' + esc(m.img) + '" alt="' +
      esc(m.label) + '"><p class="zoom-cap">' + esc(m.cap) + '</p>', m.label, 'customer', rdBrightBack);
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
    var sc = e.target.closest('[data-show-customer]');
    if (sc) { e.preventDefault(); rdShowCustomerSheet(sc.getAttribute('data-show-customer')); return; }
    var mat = e.target.closest('[data-show-material]');
    if (mat) { e.preventDefault(); rdShowMaterial(mat.getAttribute('data-show-material'), mat.getAttribute('data-id')); return; }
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

  el('backBtn').addEventListener('click', function () {
    /* Inside a delivery, Back is the page before (step-back), through the same dispatcher as a tap so the
       progress is saved and checkpointed; everywhere else it is the screen before. */
    var b = currentBack;
    if (b && b.act && Actions[b.act]) {
      Actions[b.act]({ id: b.id });
      try { saveShift(); } catch (err) { /* writeJSON already warned */ }
      try { sharedCheckpoint(checkpointTypeFor(b.act)); } catch (err) { /* never blocks */ }
      return;
    }
    if (route.name === 'stop' || route.name === 'help' || route.name === 'checkapp' || route.name === 'start') {
      /* A page reached from Home goes back to Home, not to whatever browser history holds. */
      if (route.name === 'help' && history.length > 1) { goBack(); return; }
      go('home');
      return;
    }
    goBack();
  });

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
  var helpBtn = el('helpBtn');
  if (helpBtn) helpBtn.addEventListener('click', function () { go('help'); });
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
