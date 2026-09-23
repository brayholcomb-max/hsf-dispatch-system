/* Shared by index.html (window) and service-worker.js (worker scope).
   `self` is the global object in both, so one file defines the list for both.

   v2: added the official Zelle QR.
   v3: added pricing.js.
   v4: UX/reliability pass (wizard, Outbox, smooth pricing, PIN, trucks).
   v5: pass 4.1 rule sync (terminology, reviews, custom reveal, photo, identity).
   v6: pass 4.2 production candidate.
   v7: pass 4.4 field-test candidate - ETA-first flow with Waze/Google links,
   COMPLETE without Next ETA, photo-match clarity, dispute path, review
   follow-ups, optional verified amounts, start-shift simplification.
   v8: pass 4.4.1 deploy gate - reference copy synced to ETA-first flow,
   visible +5 buffer breakdown, CURRENT VERSION release card in About.
   v9: 4.4.2 - Outbox fix: share-and-confirm then FINISH STOP / CONTINUE TO
   ROUTE no longer creates a duplicate PENDING copy of the sent message.
   v10: pass 4.6 field UX consolidation - branch reconcile, timer reset,
   photo/final split, tab resume, QR customer views, stop-form unknowns with
   auto amounts, no routine STARTING ROUTE, start-shift split, core practice.
   v12: 4.7 connected release - shared-data pairing, route sync, offline event
   queue; service worker no longer caches /api/* or /operator/*.
   v11: 4.6.1 field-sync hotfix - checklist matches live SOP (clean-shaven,
   YOUR OWN items, flashlight rule, shirt/meter handoff), no driver-facing
   backup language, customer personally uses the moisture meter, photos as
   pure volume references.
   v38: 5.0H.71 - business-date-client.js, so the phone computes Georgia's
   business date rather than the browser's UTC date, offline included.
   v45: P2R - truck-full report saved on the phone, promise-based call rule,
   proposed corrections, ROUTE UPDATE WAITING FOR CONNECTION. */
self.HSF_CACHE = 'hsf-driver-v46';

/* Everything the driver must have on the phone before the route.
   All paths are relative so the tool works at any sub-path (e.g. /driver/). */
self.HSF_PRECACHE = [
  './',
  './index.html',
  './styles.css',
  './precache-manifest.js',
  /* 5.0H.71 — the business-date policy. It MUST be cached: the Driver app reads
     Georgia's date from it, and a cold launch at a barn with no signal would
     otherwise find HSFBusinessDate undefined. */
  './business-date-client.js',
  './pricing.js',
  './sop-data.js',
  './app.js',
  './driver-shared.mjs',
  './driver-sync.mjs',
  './driver-location.mjs',
  './event-queue.mjs',
  './manifest.webmanifest',
  './assets/img/logo-wordmark.png',
  './assets/img/ref-freshman.jpg',
  './assets/img/ref-sophomore.jpg',
  './assets/img/ref-junior.jpg',
  './assets/img/qr-google-review.png',
  './assets/img/qr-venmo.png',
  './assets/img/qr-zelle.png',
  './assets/icons/icon-180.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/favicon-32.png'
];

/* The subset the OFFLINE READY check reports on by name, so an operator
   testing a driver's phone sees which field resource is missing. */
self.HSF_CRITICAL = [
  /* 5.0F: OFFLINE READY has to prove a COLD STANDALONE BOOT is possible, not
     just that the package photos are on the phone. Every file the shell loads
     is listed, because a single missing script is a blank screen. */
  { url: './', label: 'App start page' },
  { url: './index.html', label: 'App screens' },
  { url: './styles.css', label: 'App styles' },
  { url: './precache-manifest.js', label: 'Offline file list' },
  { url: './app.js', label: 'App logic' },
  { url: './pricing.js', label: 'Pricing math' },
  { url: './sop-data.js', label: 'SOP reference text' },
  { url: './driver-shared.mjs', label: 'Route sync' },
  { url: './driver-sync.mjs', label: 'Route planner' },
  /* 5.0H.62 — `driver-shared.mjs` imports this STATICALLY. Without it the
     whole shared layer fails to load: no route sync, no event queue, no
     milestones. It was in the precache list and not in the critical set, so
     OFFLINE READY could report green on a phone that had no working route
     layer at all. */
  { url: './driver-location.mjs', label: 'Driver location' },
  { url: './event-queue.mjs', label: 'Offline outbox' },
  { url: './assets/img/ref-freshman.jpg', label: 'Freshman package photo' },
  { url: './assets/img/ref-sophomore.jpg', label: 'Sophomore package photo' },
  { url: './assets/img/ref-junior.jpg', label: 'Junior package photo' },
  { url: './assets/img/qr-google-review.png', label: 'Google review QR' },
  { url: './assets/img/qr-venmo.png', label: 'Venmo QR' },
  { url: './assets/img/qr-zelle.png', label: 'Zelle QR' }
];
