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
   proposed corrections, ROUTE UPDATE WAITING FOR CONNECTION.
   v50: 4.18.0 - FILL MY SPACE: the target is the customer's space, the count is a
   planning estimate, SPACE FULL sets the actual count.
   v52: 4.20.0 - DP1: GO records the departure; one start checklist (the server's
   departure list); the return list is the one closeout; fewer taps per stop;
   the unpaired name list backs off with no signal. (v51/4.19.0 is reserved.)
   v65: 4.20.2 - hotfix: a customer with no recorded title is greeted by FIRST NAME
   ("Good morning, Martha."), never "Mr." (the Driver copy now matches the server).
   v66: 4.20.3 - livefix-2: a stop the server says is COMPLETE stays done when its route is downloaded
   again; a refused tap for a finished earlier day (STOP_DAY_OVER) makes the phone fetch today's route.
   v67: 4.20.4 - livefix-2: Senior is the fixed $1,199 on the phone (pricing.js), never 3 x the Junior price.
   v70: 4.20.5 - livefix-2: a stop HSF finished that this phone never did shows "Done. Recorded by HSF", never
   Payment: UNPAID; the route carries the payment HSF recorded (if any). (v68 and v69 are used on other branches.)
   v71: 4.20.6 - livefix-2: the Driver service worker leaves /privacy(.html) and /support(.html) to the network
   (App Store Connect links to them); the public driver name list shows first name + last initial only.
   v73: 4.20.7 - owner rule 2026-10-12 (supersedes the 10/9 "never infer"): no recorded title and an
   OBVIOUS first name is "Mr. Mercer" / "Ms. Rimm"; any other name is the first name.
   v74: 4.20.8 - owner 2026-10-13 (main): the before-barn checklist item is "Clean-shaven, no piercings, and
   customer-ready" (and the SOP text says so).
   v75: 4.20.9 - owner 2026-10-14 (main): a YOU BRING block (your own wheelbarrow, tie-down strap, and a leaf
   blower or broom; HSF provides none) on the setup screen, at the start of Practice Mode and on
   READY FOR TOMORROW; Practice's wheelbarrow and cleanup steps say "your own".
   v76: 4.20.10 - owner 2026-10-14 (main): the YOU BRING notice is a check-off: three tick boxes (my own
   wheelbarrow, my own tie-down strap, a leaf blower or broom) a driver must tick before setup
   continues, before Practice begins, and before READY FOR TOMORROW can say YOU'RE READY (fresh each
   date). The tick rides the readiness receipt as GEAR_NOT_CONFIRMED. START TODAY keeps the server
   departure list as its required check-off, now worded "your own".
   v77: 4.20.11 - livefix-3: livefix-2 (v66-v71) merged onto main's obvious-title rule (v73), no-piercings
   checklist (v74), YOU BRING block (v75) and gear check-off (v76); no behaviour change of its own.
   v78: 4.20.12 - livefix-3-store-1: the App Store web release. Inside the iPhone app (user agent
   HSFDriverNative) there is no Add to Home Screen card and no "open it in Safari"; Settings has Privacy and
   your data (privacy policy, support, Delete my data = an email to HSF); the Location card says GO to FINISH
   DAY and the speed, accountability and performance purposes. No server change, no migration.
   v79: 4.20.13 - livefix-3-store-3: Save and start adopts the truck HSF has on file when the phone's draft
   is empty (App Review stalled on retyping it). No server change, no migration.
   v80: 4.20.14 - livefix-3-store-4: a stop typed for another route or day never joins a route; a start from
   before the route's day is taken back; the night before, Home says Prepare for <customer> (owner 10/15);
   the agenda and moisture wording said out loud with their own confirm; any photo, QR or the order opens
   full screen. No server change, no migration.
   v81: 4.21.0 - order-split-trips-1 (release-c-1, on livefix-3-store-4): an order bigger than the truck comes in trips by
   the same driver. Each trip is its own stop ("Trip 1 of 2"), an earlier trip has no payment step and
   says payment is on the last trip, and route sync keys a stop by order AND trip so two trips of one
   order no longer overwrite each other.
   v82: 4.22.0 - driver-push-1 (on release-c-1): alerts on the driver's own phone. Home has one TURN ON ALERTS
   button while they are off (on an iPhone in Safari, the three Add to Home Screen steps instead); Settings has
   Send me a test alert; the service worker shows a driver alert (bodiless push, words from
   /api/driver/push-latest) and a tap opens his Home, Stops or Ready for tomorrow. Migration 0105.
   v83: 4.23.0 - driver-redesign-1 (on release-c-1, owner-approved design 2026-10-18): one thing at a time. HSF or
   Back on the left and Help on the right; Home is the next thing and one red button; Prepare for tomorrow is the
   barn time, the stops, the wheelbarrow and the strap; a delivery is "Step 2 of 6" pages; a Done page; problem
   banners only when something is wrong; Help holds everything else. Archivo and Public Sans fonts (precached).
   v84: 4.24.0 - driver-parity-1 (owner 2026-10-20: the old app's concepts must still be there): the arrival-time
   text starts Drive there again; knock and say who you are; the photo match, cleanup and after photo, showing the
   result, the review follow-up, pull away and the thank-you text are pages again; Show customer on every stop
   page; the count starts at 0; practice is scored again and shows its result.
   v85: 4.24.1 - driver-fixes-2 (owner 2026-10-20): park 2-3 houses away and check the order (package, count, fee,
   what they owe); every amount says an accepted delivery fee; the amount received is asked in sight again; ask a
   customer who reviewed to refer friends (the old way); after the thank-you the map to the next stop or the barn.
   v86: 4.24.2 - practice-eta-1 (owner 2026-10-21): the on-my-way text is on screen as soon as the map time is in (a
   sample time in Practice), with the old buffer lines, Copy and Reset; Practice copies the text and requires it
   before I'm parked, and scores each text step.
   v87: 4.25.0 - truck-pick-1 (owner 2026-10-21): a driver with two or more trucks is asked "Which truck are you
   bringing <day>?" on the Prepare card and Start today, one button per truck; "A different truck" is the typed truck
   form, which now also puts that truck on his list; the card shows "Truck: ..." with Change afterwards.
   v88: 4.25.1 - schedule-calendar-1 (owner 2026-10-22): a driver with two windows ("tryouts 12 to 2:30") sees the
   break on his route: "Break until 2:30 PM. Be back at the barn by then for load 3." before the load after it.
   v89: 4.26.1 - driver-walkthrough-fixes-1 (owner walkthrough 2026-10-22; round 1 was built as 4.26.0 and never
   shipped under its own label). Round 1: Finish the day in steps (where are you, hand over with the exact cash and
   the Venmo/Zelle list, gear, time, finish); one counter design; names on every load; "Are you sure? Target is N"
   over 120%; cash needs its amount; Start here after picking a name; no dead Home button; grey buttons say why; GO
   opens the next stop; My truck lists every truck; Home keeps the next route after Finish the day. Round 2: Apple
   Maps beside Google Maps and Waze, remembered; the materials and QR page redone; the whole checklist on Prepare and
   Start today; no "2-3 houses" with the map; the door agenda big, then "Did you say it?"; referrals only for
   reviewers; the Venmo/Zelle code full screen at once with "Paid, continue".
   v91: 4.26.3 - address-truth-1 (owner 2026-10-23: a nav button took Conrad to the wrong town; the customer typed Cumming
   with a Roswell ZIP). Apple Maps, Google Maps and Waze navigate by the verified coordinates of the address, with the
   verified address as the label and shown big on the stop. (v90 is access-notes-1 and stale-route-1: relabel at merge.)
   v92: 4.26.4 - release-m-2 (owner 2026-10-24: "Make sure bringing a blower/broom is on the same level as bringing a
   strap and wheelbarrow. Those are all three very important."). The blower or broom is the third must tick on setup,
   Practice and Prepare for tomorrow, and the third "in my truck right now" at the barn; a missing one stops the route
   the same way.
   v93: 4.26.5 - wood-type-1 (owner 2026-10-24: HSF sells Mexican wood, bigger pieces: a Junior is 180, a Sophomore 60).
   A stop carries its revision's packages and its wood; the phone prices and counts it with pricing.js packagesForWood,
   the server's own call. A custom stop asks "Mexican wood or normal wood?" before the count.
   v94: 4.26.6 - wood-at-barn-1 (owner 2026-10-24 9:40 PM: the driver says which wood is on the truck). At the barn,
   once per load, "Which wood is on the truck?" MEXICAN WOOD / NORMAL WOOD (Junior counts from the stop's own revision);
   every stop on the load follows it (targets and the count target, never prices), sent as WOOD_LOADED.
   v95: 4.26.7 - hotfix-stop-card-1 (production Sun 2026-10-25): an HSF stop sent with Expected home UNKNOWN no longer
   stops GO / "Go to <name>" on the raw Edit card; whether the customer is home is answered at the door.
   v97: 4.26.9 - route-merge-fix-1 (production Sun 2026-10-25, Rhett: 14 stops on the phone for a 4-stop route, his first
   customer three times). A new route version replaces the phone's list for that route: each customer once, recorded
   work kept on one copy with the new stop id and load; duplicates already on a phone are repaired on the next sync;
   no route sync in Practice; load state follows its customers. (v96 / 4.26.8 is driver-flow-next-1's.)
   v98: 4.26.10 - driver-flow-next-1 on route-merge-fix-1 (owner Sun 2026-10-25; built as 4.26.8 / v96, never shipped
   under that label): finishing a stop opens the next customer's one page (address, map app, one-tap minutes, the
   on-my-way text); no HSF stop is ever held on its Edit card; "They said they already left a review" records ALREADY
   REVIEWED, always asks for referrals, and the thank-you carries our info to share.
   v99: 4.27.0 - pay-wood-1 (owner Sun 2026-10-25). ZELLE: the Zelle code screen says, under the QR, "Send to
   highschool.firewood@gmail.com, NOT our phone number" with the email big and a copy button; the ETA and thank-you texts
   carried pay-wood-1's Zelle line (replaced by cash-first-1 in v101); the phone's Zelle recipient is
   always that email. WOOD: a custom stop asks "Which wood did you stack?" AFTER the final count and BEFORE the total
   (the truck's wood pre-selected, one tap required); never "Mexican" on screen, it is "Secondary wood".
   v100: 4.27.1 - wood-early-1 (owner Mon 2026-10-26). "Which wood are you stacking?" right after I'm parked, before the
   door and any count (the load's or order's wood pre-selected, one tap); every piece target follows it (Junior about
   210 normal / about 180 secondary). A custom stop still asks after the final count, pre-selected from that answer; a
   package changed to custom asks it before the total; a package's payment page says the wood. "Not sure which wood?
   Call Bray." under every wood question (his number comes with the route from the Operator, never this file).
   v101: 4.28.0 - cash-first-1 (owner Tue 2026-10-27: "We prefer cash. Cash, cash, cash"). The payment page says "Ask
   for cash first. Venmo or Zelle only if they have no cash."; the door agenda adds "We prefer cash."; the ETA text says
   "We prefer cash, paid to me once it's delivered." (no Zelle line); the thank-you names Zelle only when they did not
   pay; the reviewed thank-you no longer carries Zelle; the Zelle code screen no longer says "NOT our phone number".
   v102: 4.28.1 - wood-practice-1 (owner Fri 2026-10-30, training a new driver: no way to choose the wood in Practice
   or in Help's custom counter). A Practice stop knows both woods like a real one: "Which wood are you stacking?" after
   I'm parked (both choices, the targets follow, "Not sure which wood? Call Bray."), and a custom count asks it before
   the total. The Help custom counter asks the wood the same way and its counts, curve and total follow it (no total
   until a wood is tapped). Both use the route's own revision when one is on the phone, else Normal 210 / 70 / 20 and
   Secondary 180 / 60 / 20 (sop-data.js WOOD_COUNT_DEFAULTS, the server's own defaults).
   v103: 4.28.2 - driver-ashcroft-1 on wood-practice-1 (owner Fri 2026-10-30: the drivers are high schoolers and call
   him Mr. Ashcroft). Every sentence on the driver's phone that said "Lyle" says "Mr. Ashcroft": "Mr. Ashcroft has not
   sent your route yet", "Text Mr. Ashcroft to drop off the cash", "I gave it to Mr. Ashcroft in person", "until
   Mr. Ashcroft marks it received", the phone check's "tell / ask Mr. Ashcroft", the load list's "call Mr. Ashcroft",
   and the server's truck and availability answers. Customer texts still sign as Lyle (sender-identity.mjs).
   v104: 4.28.3 - links-last-1 on driver-ashcroft-1 (owner Sat 2026-10-31: a link in a customer text goes at the
   bottom as its own tap target, and Text the customer keeps the spacing). The thank-you, the referral note, the
   reviewed thank-you and the review-link draft end with the review link or highschoolfirewood.com alone on the last
   line; the thank-you, the on-my-way and both nobody-home texts put a blank line between lines.
   v105: 4.28.4 - referral-any-1 on links-last-1 (owner Sat 2026-10-31: "did you ask for a review or a referral?").
   "I asked for a referral" on the review pages records a referral without a review (the same REFERRAL_ASK note), and
   the thank-you offers "put our info in it" (on after a yes): the phone and website, before any review link.
   v106: 4.29.0 - order-photos-1 (owner, asked for a while; Carbridge 10/31, Kenmore 11/1). The customer's photos of where
   the wood goes (the spot, the rack, the gate), attached to the order by the Operator, show on the stop next to the
   note (Drive there, Placement, the night-before order, nobody home), tap for full screen with the caption. They come
   with the route, also after it was sent, and are saved on the phone ("hsf-order-photos", kept across updates, a
   customer's photos deleted once he is off the route). A note or placement Lyle changed after the route was sent is
   shown labelled "Updated note from HSF". (v102-v105 are rc-1102's: text-links-1, referral-any-1, driver-ashcroft-1,
   wood-practice-1.)
   v107: 4.29.1 - wood-160-1 (owner Sun 2026-11-01: a secondary-wood Junior is 160 pieces, not 180; Sophomore 60 and
   Freshman 20 unchanged; prices unchanged). sop-data.js WOOD_COUNT_DEFAULTS is Secondary 160 / 60 / 20, the server's
   DEFAULT_WOOD_COUNTS and standards rev 7, so Practice and the Help custom counter say "about 160 pieces" when no route
   on the phone brought its revision. A real stop still counts and prices from its own stamped revision.
   v109: 4.32.0 - senior-3-1 (owner 2026-11-02: "senior should be 3.1 juniors"): pricing.js sizes a Senior as
   3.1 Junior-equivalents in 3 deliveries (651 pieces of normal wood, 217 a delivery; 496 / 165 secondary);
   the Senior lines in Settings and the standards note say "a little more than three Juniors".
   v110: 4.33.0 - split-order-1 (owner 2026-11-05: "split one order across two drivers or multiple drivers"). A stop
   that is one part of an order the Operator split across drivers says "Part 1 of 2" (not "Trip"), brings only its
   part, and a part that does not collect says "No payment at this stop, collected by Sawyer": no payment step, the
   agenda's payment point and the door statement name the driver who collects, and the review is his too.
   v111: 4.34.0 - on-time-1 (owner 2026-11-06: "we need to make it so the drivers have to be more on time"). On the route's
   own day, until he checks in at the barn (the moisture meter, or loading load 1), Home says how long until the barn time
   he was told ("In 25 min", "12 min past your barn time") and offers I'm running late: one tap of 10 min to 1 h 30 min,
   kept on the phone with no signal and sent to HSF (/api/driver/on-time), then Home says "You told HSF: there about
   2:40 PM". Parking at a stop 20+ minutes later than finishing the last one plus the planned drive asks once, one tap:
   traffic, gas, food, wrong turn, customer issue, other. Stops now carry the route's frozen planned times.
   v112: 4.35.0 - no-idle-1 (owner 2026-11-07: "If a driver gets there earlier, they can send a text: 'Hey, is it okay if I
   come a little bit earlier?'"). On the arrival-time page, when the time his map gives gets him to a customer 10+ minutes
   before the window they were told (the day-before text; else their promised window), one tap "Ask to come early" opens
   the ready text ("Hi Mr. Price, this is Conrad with High School Firewood. Is it okay if I come a little earlier, around
   2:45?") and tells HSF he asked; then "Did Mr. Price say yes?" Yes / No. Being early is an ask, no longer a "call
   instead". Stops carry the told window and the planned wait.

   v113: 4.36.0 - pay-later-1 (owner 2026-11-07: Alton Hixon's customer was not home and he "couldn't select an option
   that said they didn't pay"; Bowman's not-home customers want Venmo). The payment page has "Customer not home / will pay
   later" (first on the not-home path): delivered, still owed (UNPAID, pay_later / PAY_LATER). "Text them the pay link"
   opens Messages to the customer: the total, Zelle and Venmo first, the official Zelle email, and the Venmo link alone on
   the last line (HSF's one Venmo, @HighSchoolFirewood, now the default and enforced like the Zelle email; the same
   account as qr-venmo.png); "I sent the pay link" records when. The
   thank-you says "this is <driver> with High School Firewood" and ends with the ask (or points at the pay link); the
   review link is its own text right under it; one tap sends the Zelle or Venmo code (also Help > Send a payment code).
   v110-v112 are split-order-1, on-time-1, no-idle-1.
   v114: 4.37.0 - live-dispatch-1 (owner 2026-11-07: Dan canceled at the door after Bowman had parked, and the phone had no
   way to say so; "Junior time is too long, especially unloading"). Before the wood is stacked, "Customer canceled or
   refused" opens one short screen (canceled / refused, why, did wood come off) and closes the stop at $0 with the reason:
   HSF hears it at once (DOOR_CANCELED) and the stop stays on his route as closed. On a Junior stop, after I'm parked:
   "Goal: 50 min for a Junior" and the minutes so far (every 20 s), a gentle word past the goal (no buzzer, no red),
   "Start unloading" one tap (UNLOAD_STARTED), and the count's "N stacked" is the STACKED tap. Coaching only.
   Never stuck (Barrett 11/7, stuck on "Call the customer" while the office texted Mr. Mullingham): the arrival text, the call
   banner, the not-home text, the photo match, the after photo, showing the result and the video each have one quiet
   "Office is handling it / Skip" with why (NOTE STEP_SKIPPED + an INFO problem for HSF); a stop the Operator marked
   "Office handles customer contact" asks for no text or call ("Office is in touch with X. Just deliver."); the review's
   "Why didn't you ask?" has one-tap reasons.
   v116: 4.39.0 - price-photo-1 (owner Bray 2026-11-09; v115 / 4.38.0 is wood-from-order-1, unshipped on this base).
   v117: 4.40.0 - price-change-1 (owner Bray 2026-11-09): the new list $49 / $145 / $345 / Senior $1,299 on the phone (a
         phone still holding $39 / $109 / $295 takes it once), a door upgrade priced from the stop's revision.
   v118: 4.41.0 - price-calc-1 (owner Bray 2026-11-13: Help's Order calculator and Practice showed the OLD prices, and
         the custom amount had no primary/secondary switch that started on secondary). The calculator and Practice price
         from HSF's ACTIVE revision (sent with every route check; never the oldest route on the phone), the wood switch
         starts on Secondary and the total shows at once; no wood anywhere is secondary on the phone and the server.
   v119: 4.42.0 - live-track-1 (owner Bray 2026-11-13: "full live tracking ... how fast they're moving"). While a route
         shares, every screen says "Sharing your location with HSF while you deliver"; on an iPhone in the browser it
         links the HSF Driver app (App Store, unlisted), the only way it keeps working in Maps. Driving fixes every
         20 s (was 45 s), from the server's cadence.
   v120: 4.43.0 - review-ref-1 (owner Bray 2026-11-13: "just ask for a referral instead of a review"). A customer HSF
         knows already left a Google review (the route's prior_review, the order's ALREADY, or a reviewer on file) gets
         one page: "They already left us a review. Thank them for it and ask for a referral instead:", the owner's
         words, who they named and their number. "They say they never left a review" brings the ordinary ask back.
         Help > My referrals: friends he named at the door, how many ordered and were delivered (owner 11/14).
   v121: 4.44.0 - weekend-1 (2026-11-14): ONE release of the finished branches. live-track-1 (v119: the sharing line,
         10 s / 25 m driving cadence, red LOCATION OFF banner, one full-screen location ask, GET THE APP on an iPhone in
         Safari, sharing starts by itself after GO or after leaving the barn), review-ref-1 (v120: a referral instead of
         a review for a customer who already reviewed; Help > My referrals) and stale-route-1 (built as 4.26.2 / v90 on 10/23, never shipped:
         an earlier day on the phone no longer hides today's route; a day closed on HSF, all done, or never started gives
         way by itself, an unfinished one offers "Get today's route" on Home and in Help).
   v129: 4.52.0 - security-1 (owner, Sun 2026-11-29): choosing your name no longer pairs the phone on the spot. The
         phone asks, shows "Waiting for approval", and opens by itself when Bray or the Operator approves it on TODAY;
         a denied request says so. Phones already paired keep working.
   v128: 4.51.0 - loading-clarity-1 (owner Bray, Tue 2026-11-24 noon: "It's many times unclear what pile they should be
         pulling from ... it's not clear when they should just be loading as much as possible and when they should be
         counting"). Every load opens with numbered steps, one big line per customer: WHERE (the TRAILER when the office
         marks it has wood, the SENIOR pile for a Senior, PRIMARY only when the order says so, else SECONDARY) and HOW
         MUCH (COUNT and the exact pieces, or FILL). A Senior delivery is 165 pieces from the SENIOR pile ("Senior
         delivery 2 of 3"), its door counter too. Home and Start say the same steps short. (v125 review-status-1, v126
         checkpoint-fix-1 and v127 split-pay-1 are taken by their branches.)
   v127: 4.50.0 - split-pay-1 (Tue 2026-11-24; v125 / 4.48.0 is review-status-1, v126 / 4.49.0 is checkpoint-fix-1). Ansel
         Dalvane 11/24: "A customer split his payment with cash and Venmo. Make it on the app to where I can enter that in."
         The payment step offers "Paid two ways?" under the five choices (one way stays the default): what they gave each
         way and the tip once, the sum and the difference said plainly, Next only when it adds up; the cash part goes in
         the envelope, the Venmo/Zelle part to HSF's check. Offline like any payment (PAYMENT carries the ways).
   v126: 4.49.0 - checkpoint-fix-1 (Mon 2026-11-23; v125 / 4.48.0 is claimed by review-status-1). A day closed before
         the office sent the next one: Home now says "Your next route is tomorrow" with Prepare for tomorrow, from the
         route HSF offered on its last check (the held route's laterDates never hears of a day sent after the close).
         Server side, the same release stops the "Your saved work is from a different route" banner on every open
         (checkpoint GET: newest received, never a closed day or one before yesterday).
   v125: 4.48.0 - review-status-1 (owner Bray, Mon 2026-11-23: "Design the app so drivers know in the app if people have
         left a review"). The stop page and the customer card say, by the customer's name, "Already left us a Google
         review ✓ (Oct 12)" with "Ask for a referral instead.", or "No review yet" (the review feed
         is fresh and nothing matches them), or nothing when HSF cannot say. The review ask, the card's
         Review row and the QR sheet are unchanged.
   v124: 4.47.0 - move-stop-1 (owner Bray, Sun 2026-11-22 5:10 PM: "get the order to Mose"). A stop the office adds or
         moves onto his route says "NEW STOP added by the office" (Home, the route list) until he opens it; a stop the
         office moves to another driver leaves his phone at once (even after his ETA text) and Home says who went; FINISH
         DAY over open stops offers "The office moved these / I'm not doing them" (the day closes, the stops stay owed).
   v123: 4.46.0 - barn-checkin-1 (owner Bray, Sun 2026-11-22: "these guys need to login when they get to the barn").
         On the route's morning Home and Start ask "At the barn?" first: I'M AT THE BARN records the time with one fresh
         fix (queued with no signal) and turns location sharing on for the route. Barn load taps carry a quick fix. Nothing
         is ever blocked: an off-site check-in is recorded and said back to him.
   v122: 4.45.0 - driver-close-1 (Bowman and Sawyer, Sat 2026-11-14: "I clicked finish day and it says my day is closed").
         A FINISH DAY that HSF refuses is NOT closed on the phone: "Your day is NOT closed", the open customer by name,
         "Did you deliver <name>?" DELIVERED (the missing finish goes out, no time made up) / NOT DELIVERED (the office is
         told), then the close is asked again. The payment page shows the tip box, and more cash than is owed asks once:
         "Is the extra $X a tip for you?" YES moves the difference into the tip.
   THE AGREED PRICE WINS: Sarah Lallingham had agreed $202 for 140 pieces and the phone asked for the count's $253.72; a
   final custom count is now priced by pricing.js agreedCountedCents over the agreed price HSF sends live (agreed_price):
   the agreed price for up to its pieces, plus what extra pieces add, said under the total with both figures. THE STACK
   PHOTO SAVES ITSELF: "Take stack photo" opens the camera and the photo goes into a queue on the phone (IndexedDB,
   driver-sync.mjs createStackPhotoQueue) that sends it to HSF by itself until HSF has it; "Saving to HSF" / "Saved to
   HSF. Nothing to send." replace "I texted it". Texting is only the way out when HSF refuses a photo.
   v108: 4.31.0 - extra-work-hourly-1 (Sun 2026-11-01, a customer: "$315 plus $32 an hour for moving the old wood out
   of his porch rack"; Conrad timed 1 h 13 min and the payment screen could only ask for $315). A stop whose order has
   extra work by the hour shows it on the stop card and gets an "Extra work" page before payment: Start / Stop timer, or
   the minutes typed, and the stop cannot finish without it. What they owe is the package + accepted fee + rate x time
   to the nearest dollar (pricing.js extraWorkCents, worked out on the phone, offline); the minutes go out with PAYMENT
   and COMPLETE. 4.30.0 was an old integration preview's number (v72), so this is 4.31.0.
   (v53-v64 are left free for parked branches; v68, v69 and v72 are used on other branches.) */
self.HSF_CACHE = 'hsf-driver-v129';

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
  './assets/icons/favicon-32.png',
  /* driver-redesign-1: the design's fonts (SIL Open Font License), so the barn with no signal draws the same
     screen. Not critical: a phone without them falls back to the system font. */
  './assets/fonts/archivo-latin.woff2',
  './assets/fonts/public-sans-latin.woff2'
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
  /* FR1 — Georgia's business date. It was precached but not critical, so a
     worker whose fetch of it failed still installed and OFFLINE READY read
     green, and the readiness screen then threw on HSFBusinessDate at the barn. */
  { url: './business-date-client.js', label: 'Business date' },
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

/* WHICH APP GENERATION IS THIS PHONE ACTUALLY RUNNING, AND IS IT WHOLE?
   (FR1, 2026-09-25.) One definition, read by the Driver page (app.js and
   driver-shared.mjs). It lives in this file because this is the one classic
   script both the page and the worker already load, and a Node test can run it
   as it ships.

   THE FIELD BUG THIS EXISTS FOR. Conrad's iPhone had the current app, complete,
   controlled, holding the route, and the readiness screen said "An app update
   only half finished". The cause was the PAGE creating caches. `caches.open(name)`
   CREATES the cache when it does not exist, and three page-side checks called it
   with the name baked into the document they were loaded with. An old Safari tab
   (or the app itself, mid-session, right after an update) still carries the old
   name, so after the new worker had retired that generation the old page brought
   it back, and `prepareOffline` even refilled it. Two Driver caches then read as
   MIXED_GENERATION on every check that followed, for good, because only the next
   worker's activate ever deletes anything.

   THE RULES, so it cannot come back:
     1. THE PAGE NEVER CREATES A CACHE. It asks the worker, which owns its own
        generation. With no worker to ask, it reads only a cache that already
        exists (`caches.has` first), and never opens one that does not.
     2. "OFFLINE READY" IS ABOUT THE GENERATION A COLD BOOT WILL RUN, which is
        the controlling worker's, not whichever one the open document came from.
     3. A LEFT-OVER OLD CACHE IS NOT A FAULT. It is reported as `obsolete` and
        the worker deletes it once its own generation is proven complete. Only
        OLDER generations: a newer one is an update still installing.
     4. AN OUT-OF-DATE DOCUMENT IS NOT A BROKEN PHONE. `page_stale` says the open
        tab is older than the app; closing it is the whole fix.

   `opts.prepare` asks the worker to re-fetch anything its generation is missing
   (the old PREPARE FOR OFFLINE USE, done by the owner of the cache).
   Resolves, never rejects, with:
     { page_generation, generation, source: WORKER|PAGE|NONE, controlling,
       exists, complete, missing: [{url,label}], page_stale, obsolete: [names] } */
self.HSF_offlineGeneration = function (opts) {
  opts = opts || {};
  var g = self;
  var page = g.HSF_CACHE || null;
  /* The generation prefix, derived rather than written out, so the deploy
     script's grep for the cache name still finds HSF_CACHE first. */
  var prefix = page ? String(page).replace(/\d+$/, '') : null;
  var critical = g.HSF_CRITICAL || [];
  var out = {
    page_generation: page, generation: null, source: 'NONE', controlling: false,
    exists: false, complete: false, missing: [], page_stale: false, obsolete: []
  };
  var sw = null;
  try { sw = (g.navigator && g.navigator.serviceWorker) || null; } catch (e) { sw = null; }
  var ctrl = sw && sw.controller;
  out.controlling = !!ctrl;
  if (typeof caches === 'undefined') {
    out.missing = [{ label: 'Offline storage not available in this browser' }];
    return Promise.resolve(out);
  }

  function allCritical() {
    return critical.map(function (c) { return { url: c.url, label: c.label || c.url }; });
  }

  /* Either shell key satisfies both: the host redirects one to the other. */
  function checkCache(cache) {
    return Promise.all(critical.map(function (item) {
      return cache.match(item.url, { ignoreSearch: true }).then(function (hit) {
        if (hit) return null;
        if (item.url === './' || item.url === './index.html') {
          return cache.match(item.url === './' ? './index.html' : './', { ignoreSearch: true })
            .then(function (alt) { return alt ? null : item; });
        }
        return item;
      }).catch(function () { return item; });
    })).then(function (res) {
      return res.filter(Boolean).map(function (c) { return { url: c.url, label: c.label || c.url }; });
    });
  }

  function askWorker() {
    if (!ctrl || typeof MessageChannel === 'undefined') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (v) { if (done) return; done = true; resolve(v); };
      var timer = setTimeout(function () { finish(null); }, opts.timeoutMs || (opts.prepare ? 60000 : 3000));
      try {
        var ch = new MessageChannel();
        ch.port1.onmessage = function (e) { clearTimeout(timer); finish((e && e.data) || null); };
        ctrl.postMessage({ type: opts.prepare ? 'HSF_PREPARE' : 'HSF_GENERATION',
          page_generation: page }, [ch.port2]);
      } catch (err) { clearTimeout(timer); finish(null); }
    });
  }

  /* No worker answered. Read the page's own generation, and only if it exists. */
  function readOwn() {
    out.generation = page;
    out.source = page ? 'PAGE' : 'NONE';
    if (!page) { out.missing = allCritical(); return Promise.resolve(); }
    return caches.has(page).then(function (has) {
      out.exists = !!has;
      if (!has) { out.missing = allCritical(); return null; }
      return caches.open(page).then(function (cache) {
        var fill = !opts.prepare ? Promise.resolve() : Promise.all((g.HSF_PRECACHE || []).map(function (url) {
          /* Filling a generation that already exists is safe: it is this
             document's own, and the worker installing it put it there. */
          return cache.match(url, { ignoreSearch: true }).then(function (hit) {
            if (hit || url === './' || url === './index.html') return null;
            var req;
            try { req = new Request(url, { cache: 'reload' }); } catch (e) { req = url; }
            return cache.add(req).catch(function () { return null; });
          });
        }));
        return fill.then(function () { return checkCache(cache); })
          .then(function (missing) { out.missing = missing; });
      });
    });
  }

  return askWorker().then(function (w) {
    if (w && w.generation) {
      out.generation = String(w.generation);
      out.source = 'WORKER';
      out.exists = !!w.exists;
      out.missing = Array.isArray(w.missing) ? w.missing : [];
      /* What the worker retired while answering still counts as found. */
      out.obsolete = Array.isArray(w.swept) ? w.swept.slice() : [];
      return null;
    }
    return readOwn();
  }).then(function () {
    out.complete = !!out.exists && out.missing.length === 0;
    return caches.keys();
  }).then(function (keys) {
    /* Obsolete means OLDER than the generation the phone boots. A newer one
       is an update installing, which is neither a fault nor a leftover. */
    var cur = Number(String(out.generation || '').slice(prefix ? prefix.length : 0));
    (keys || []).forEach(function (k) {
      if (!prefix || String(k).indexOf(prefix) !== 0 || k === out.generation) return;
      var tail = String(k).slice(prefix.length);
      var n = Number(tail);
      if (tail !== '' && isFinite(cur) && isFinite(n) && n < cur && out.obsolete.indexOf(k) === -1) out.obsolete.push(k);
    });
    out.page_stale = !!(page && out.generation && page !== out.generation);
    return out;
  }).catch(function () {
    out.complete = false;
    if (!out.missing.length) out.missing = [{ label: 'Could not read the offline cache' }];
    return out;
  });
};
