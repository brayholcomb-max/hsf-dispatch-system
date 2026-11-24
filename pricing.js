/* HSF pricing math — ONE authoritative implementation.
   Loaded by index.html (before app.js) and runnable in Node for regression
   tests (tests/pricing.test.js). All money math is integer cents, half-up,
   which reproduces every worked example in the SOPs exactly.

   Package counts/prices are NOT stored here — they live in the operator
   settings (settings.packages) and are passed in, so an operator edit
   propagates everywhere automatically. */

(function (global) {
  'use strict';

  function roundHalfUp(x) { return Math.floor(x + 0.5); }
  function toCents(dollars) { return Math.round(Number(dollars) * 100) || 0; }
  function fromCents(cents) { return cents / 100; }

  /* 2.5% no-stacking discount. Pre-selected dumped orders only.

     DISCOUNT FIRST, THEN SUBTRACT — and that order matters to the cent.

     Rounding the discounted TOTAL and rounding the DISCOUNT give different
     answers whenever 2.5% of the price lands on an exact half-cent, which at
     HSF's actual price list it does for every package:

       Freshman  $39   2.5% = 97.5c   -> $38.02 subtracting, $38.03 rounding the total
       Sophomore $109  2.5% = 272.5c  -> $106.27              $106.28
       Junior    $295  2.5% = 737.5c  -> $287.62              $287.63

     and at the list from 2026-11-09 (price-change-1) just the same:

       Freshman  $49   2.5% = 122.5c  -> $47.77               $47.78
       Sophomore $145  2.5% = 362.5c  -> $141.37              $141.38
       Junior    $345  2.5% = 862.5c  -> $336.37              $336.38

     The left column is what the business actually uses. The customer-facing
     website quotes it, and the owner's own Revenue Track banks it: Josh Yallingham
     is recorded at $38.02 and Sarah Rollingham at $106.27, both real deliveries,
     both paid. The right column was this file's answer, and it had already been
     patched once per-order — 5.0C records Sarah's phone showing $106.28 against
     a submitted $106.27 and fixing that ONE order with an override, which left
     the rule intact to do it again to the next customer.

     A penny is not the point. The app quoting a customer a different number
     from the one they agreed to on the website is the point, and so is a
     "revenue" total that cannot be tied back to the owner's records. */
  function dumpedTotalCents(baseCents) {
    return baseCents - roundHalfUp(baseCents * 25 / 1000);
  }

  /* WHO GETS THE DUMP DISCOUNT — ONE RULE, READ BY THE PHONE AND THE SERVER (LD-6, 2026-09-29).

     The discount belongs to a customer who PRE-SELECTED dumping and whose wood
     was dumped. Two changes at the door, and both lose it:

       DUMPED -> STACKED   stacked after all: the full stacked price.
       STACKED -> DUMPED   a dump decided at the door never earns a discount.

     The phone priced a counted custom stop with the service it had recorded;
     the server priced the same count with the ORDER's pre-selected service.
     A customer changed from DUMPED to STACKED paid the full price and HSF
     booked the discounted one. Both sides now call these, with the same inputs:
     the FINAL service and whether a dump was decided at the door. */
  function upperService(v) { return String(v === null || v === undefined ? '' : v).toUpperCase(); }
  function dumpDiscountApplies(finalService, dumpedAtDoor) {
    return upperService(finalService) === 'DUMPED' && !dumpedAtDoor;
  }
  /* A dump the customer did not pre-select is, by definition, decided at the door. */
  function isDumpedAtDoor(orderedService, finalService) {
    return upperService(finalService) === 'DUMPED' && upperService(orderedService) !== 'DUMPED';
  }
  /* `rate` is a stamped standards revision's dump rate; the shipped 2.5% is exact integer maths. */
  function discountedCents(baseCents, rate) {
    if (rate === undefined || rate === null || Math.abs(Number(rate) - 0.025) < 1e-9) return dumpedTotalCents(baseCents);
    return baseCents - roundHalfUp(baseCents * Number(rate));
  }
  function serviceTotalCents(baseCents, finalService, dumpedAtDoor, rate) {
    return dumpDiscountApplies(finalService, dumpedAtDoor) ? discountedCents(baseCents, rate) : baseCents;
  }

  /* Approved SMOOTH custom-order formula (v4; supersedes the v3 stepped
     formula, which created price cliffs at tier boundaries):
       A) 1..F      -> count x (FP / F)
       B) F+1..S    -> FP + (count - F) x ((SP - FP) / (S - F))
       C) S+1..J    -> SP + (count - S) x ((JP - SP) / (J - S))
       D) > J       -> count x (JP / J)
     Exactly F = FP, exactly S = SP, exactly J = JP. Monotonic non-decreasing,
     and fewer pieces can never cost more than the next full package.
     `packages` is the operator-configured standards object. */
  function customTotalCents(count, packages) {
    count = Math.max(0, Math.floor(Number(count) || 0));
    if (!count) return 0;
    var F = packages.FRESHMAN.count, S = packages.SOPHOMORE.count, J = packages.JUNIOR.count;
    var FP = toCents(packages.FRESHMAN.price), SP = toCents(packages.SOPHOMORE.price), JP = toCents(packages.JUNIOR.price);
    if (!F || !S || !J) return 0;
    if (count <= F) return roundHalfUp(count * FP / F);
    if (count <= S) return roundHalfUp(FP + (count - F) * (SP - FP) / (S - F));
    if (count <= J) return roundHalfUp(SP + (count - S) * (JP - SP) / (J - S));
    return roundHalfUp(count * JP / J);
  }

  /* Which pricing segment a count sits in, for display. */
  function customSegment(count, packages) {
    if (count > packages.JUNIOR.count) return 'ABOVE_JUNIOR';
    if (count > packages.SOPHOMORE.count) return 'S_TO_J';
    if (count > packages.FRESHMAN.count) return 'F_TO_S';
    return 'UP_TO_F';
  }

  function customSegmentLabel(count, packages) {
    switch (customSegment(count, packages)) {
      case 'ABOVE_JUNIOR': return 'Junior rate';
      case 'S_TO_J': return 'Sophomore–Junior rate';
      case 'F_TO_S': return 'Freshman–Sophomore rate';
      default: return 'Freshman rate';
    }
  }

  /* Marginal per-piece rate of the current segment, in cents (display). */
  function customRateCents(count, packages) {
    var F = packages.FRESHMAN.count, S = packages.SOPHOMORE.count, J = packages.JUNIOR.count;
    var FP = toCents(packages.FRESHMAN.price), SP = toCents(packages.SOPHOMORE.price), JP = toCents(packages.JUNIOR.price);
    switch (customSegment(count, packages)) {
      case 'ABOVE_JUNIOR': return JP / J;
      case 'S_TO_J': return (JP - SP) / (J - S);
      case 'F_TO_S': return (SP - FP) / (S - F);
      default: return FP / F;
    }
  }

  /* Better Value: the next standard package above `count`, if the count has
     reached `threshold` (default 85%) of its target. Returns null, or
     { pkg, addPieces, addCents } — "add X pieces for only $Y more". */
  function betterValue(count, packages, threshold) {
    count = Math.max(0, Math.floor(Number(count) || 0));
    if (!count) return null;
    threshold = threshold || 0.85;
    var order = [['FRESHMAN'], ['SOPHOMORE'], ['JUNIOR']];
    for (var i = 0; i < order.length; i++) {
      var key = order[i][0];
      var p = packages[key];
      if (count >= p.count) continue;               // already at/above this package
      if (count < p.count * threshold) return null; // not close enough to the next one
      var addCents = toCents(p.price) - customTotalCents(count, packages);
      if (addCents <= 0) return null;
      return { pkg: key, addPieces: p.count - count, addCents: addCents };
    }
    return null;                                    // at/above Junior
  }

  /* SENIOR IS A FIXED PACKAGE PRICE (pricing-authority-1, owner 2026-10-02).

     It was derived as 3 × the Junior price, so a $295 Junior made every Senior $885 while the
     website and the owner sell it at one fixed price ("three loads held in your name through March").
     The price is now one constant and nothing about the Junior can move it. What a Senior IS
     is three deliveries of a little more than a Junior each (3.1 Juniors in all, below): the customer owes the whole
     price once, at the first load, and loads two and three are deliveries owed, never another charge (senior-loads.mjs).
     `packages` is still accepted so no caller has to change shape; it is ignored on purpose.

     THE PRICE IS $1,299 FROM 2026-11-09 (price-change-1, owner Bray: Freshman $49, Sophomore $145, Junior $345,
     Senior $1,299). It was $1,199 before. A Senior SOLD at $1,199 keeps its $1,199: the order carries its own price
     (amount_due_cents / amount_override_cents), and isSeniorPriceCents still recognises the old figure, so a $1,199
     Senior is set up, planned and collected exactly as before. Only a Senior priced from now on is $1,299. */
  var SENIOR_PRICE_CENTS = 129900;
  /* Every price a Senior has been sold at before the current one, newest first. Never priced from; recognised only. */
  var SENIOR_PRICES_BEFORE_CENTS = [119900];
  function isSeniorPriceCents(cents) {
    var c = Math.round(Number(cents));
    if (!isFinite(c) || c <= 0) return false;
    return c === SENIOR_PRICE_CENTS || SENIOR_PRICES_BEFORE_CENTS.indexOf(c) !== -1;
  }
  var SENIOR_LOADS = 3;
  /* A SENIOR IS A LITTLE MORE THAN THREE JUNIORS (senior-3-1, owner 2026-11-02: "senior should be
     3.1 juniors"). Its size is 3.1 Junior-equivalents of truck, brought in SENIOR_LOADS deliveries,
     so each delivery is a little more than a Junior (3.1 / 3). The size is data: a standards
     revision may carry packages.SENIOR_JE (saveStandards' senior_junior_equivalents); a revision
     without it, and every caller that passes no packages, gets the owner's 3.1. */
  var SENIOR_JUNIOR_EQUIVALENTS = 3.1;
  function seniorJe(packages) {
    var v = Number(packages && packages.SENIOR_JE);
    return isFinite(v) && v >= 1 && v <= 6 ? v : SENIOR_JUNIOR_EQUIVALENTS;
  }
  function seniorPriceCents(packages) {
    return SENIOR_PRICE_CENTS;
  }
  /* Pieces across all deliveries (3.1 Juniors of this wood); one delivery is seniorLoadCount. */
  function seniorTotalCount(packages) {
    return Math.round(seniorJe(packages) * packages.JUNIOR.count);
  }
  function seniorLoadCount(packages) {
    return Math.round(seniorJe(packages) / SENIOR_LOADS * packages.JUNIOR.count);
  }

  /* TWO KINDS OF WOOD, ONE PRICE LIST (wood-type-1, owner 2026-10-24).

     HSF now sells "Mexican wood" beside its normal wood. The pieces are bigger, so the same pile
     is fewer pieces: a Mexican Junior is 160 pieces (standards rev 7, owner 2026-11-01; 180 under rev 6)
     where a normal Junior is 210, a Mexican Sophomore 53 where a normal one is 70 (a third of 160, owner
     2026-11-06, rev 8; it was 60 on revs 6-7), and a Freshman
     is 20 either way. THE PRICES DO NOT CHANGE: a Junior is one price whichever wood it is.

     What changes is the CUSTOM curve, because a custom order is priced by the piece and the curve
     runs through the package counts. On the morning of 10/24 the only lever was a new standards
     revision, so rev 2 made EVERY custom order Mexican (190 pieces = $295), the normal-wood ones
     included, and the phones (which priced from their own 210) disagreed with the server about
     every Mexican custom count. The fix is a wood type, and this is the one function that turns a
     standards revision's package list into the list for one wood:

       packages     the revision's packages (counts AND prices; this is the NORMAL wood)
       woodCounts   { MEXICAN: { FRESHMAN: {count}, SOPHOMORE: {count}, JUNIOR: {count} } } or null
       woodType     'NORMAL' | 'MEXICAN' | anything else (= NORMAL)

     Only COUNTS come from woodCounts; prices always come from `packages`, so a price edit reaches
     both woods and the two can never be priced apart by accident. A revision with no woodCounts
     (rev 1 and the 10/24 stopgap rev 2) has one list for every wood, which is what it always had.
     The phone and the server both call this, then customTotalCents, with the same inputs (LD-6). */
  var WOOD_TYPES = ['NORMAL', 'MEXICAN'];
  function normalizeWoodType(v) {
    var s = upperService(v).trim();
    return (s === 'NORMAL' || s === 'MEXICAN') ? s : null;
  }
  /* THE WOOD WHEN NOTHING SAYS WHICH (price-calc-1; owner Bray 2026-11-08: "It should always be secondary ... It should
     only be normal if we specify that there's a difference or the customer is specifically asking for it", and
     2026-11-13: the calculator "should default to SECONDARY"). Every "no wood given" in the phone and the server falls
     back to this one value, never to NORMAL: an order, a day, a stop or a calculator with no wood of its own is
     secondary ("MEXICAN" stored; "Secondary wood" on every screen). NORMAL only where something set it. */
  var DEFAULT_WOOD_TYPE = 'MEXICAN';
  function woodOrDefault(v) { return normalizeWoodType(v) || DEFAULT_WOOD_TYPE; }
  function packagesForWood(packages, woodCounts, woodType) {
    var t = normalizeWoodType(woodType);
    var counts = (t && t !== 'NORMAL' && woodCounts && woodCounts[t]) || null;
    if (!counts || !packages) return packages;
    var out = {};
    for (var k in packages) {
      if (!Object.prototype.hasOwnProperty.call(packages, k)) continue;
      var row = packages[k];
      if (row && typeof row === 'object') {
        var copy = {};
        for (var f in row) if (Object.prototype.hasOwnProperty.call(row, f)) copy[f] = row[f];
        out[k] = copy;
      } else out[k] = row;
    }
    ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].forEach(function (key) {
      var c = counts[key];
      var n = Math.round(Number(c && typeof c === 'object' ? c.count : c));
      if (out[key] && isFinite(n) && n > 0) out[key].count = n;
    });
    return out;
  }
  /* Whether the wood changes anything on this revision: false for a revision with one list. */
  function woodMatters(packages, woodCounts) {
    var m = packagesForWood(packages, woodCounts, 'MEXICAN');
    if (!m || m === packages) return false;
    return ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].some(function (k) {
      return packages[k] && m[k] && Number(packages[k].count) !== Number(m[k].count);
    });
  }

  /* EXTRA WORK BY THE HOUR (extra-work-hourly-1, 2026-11-01). A customer agreed to "$315 plus $32 an hour for
     moving the old wood out of his porch rack"; Conrad timed 1 h 13 min and the phone could only ask for $315, so the
     $39 was never collected. The charge is rate x minutes, to the NEAREST DOLLAR, half up, in integer cents only:
     3200 x 73 = 233600 cent-minutes; (233600 + 3000) / 6000 = 39.43 -> $39. Zero or no minutes is $0.
     ONE implementation: the phone's payment screen, the server's books and the Operator's sheet all call this. */
  var EXTRA_WORK_DEFAULT_RATE_CENTS = 3200;
  function extraWorkCents(rateCentsPerHour, minutes) {
    var r = Math.round(Number(rateCentsPerHour));
    var m = Math.round(Number(minutes));
    if (!isFinite(r) || !isFinite(m) || r <= 0 || m <= 0) return 0;
    return Math.floor((r * m + 3000) / 6000) * 100;
  }
  /* 73 -> "1 h 13 min", 45 -> "45 min", 120 -> "2 h". */
  function minutesWords(minutes) {
    var m = Math.max(0, Math.round(Number(minutes) || 0));
    var h = Math.floor(m / 60), r = m % 60;
    if (!h) return r + ' min';
    return h + ' h' + (r ? ' ' + r + ' min' : '');
  }

  /* THE AGREED PRICE WINS AT THE DOOR (price-photo-1, owner Bray 2026-11-09).

     THE DEFECT. Sarah Lallingham's CUSTOM order (140 pieces, dumped, 11/7) carried an owner-set total of $202
     ("Hal Lallingham confirmed $202"), and the stop went out with $202 due. The driver counted 140 and tapped
     "Customer said stop"; from that moment the phone priced the COUNT ($253.72 from the per-piece curve) and
     the server repriced the stop the same way (CORRECTION:driver-custom-count), so the customer paid $51.72
     more than HSF had agreed. A counted custom stop ignored amount_override_cents entirely.

     THE RULE, one implementation for the phone's payment screen, the server's payment check and its
     repricing (functions/api/driver/events.js):

       no agreed price           the count's price, as before
       agreed $0                 $0 (a make-good, a split trip): never anything added
       agreed, pieces unknown    the agreed price (a fill-my-space order, or no count was recorded with it)
       delivered <= agreed pcs   the agreed price. A short delivery keeps the agreed price; HSF is told
                                 (AGREED_PRICE_SHORT) so the owner can decide, never the driver at the door
       delivered >  agreed pcs   the agreed price + what the EXTRA pieces add on the standard curve
                                 (price(delivered) - price(agreed pieces), same service, same wood), shown to the
                                 driver as both figures, and HSF is told (AGREED_PRICE_EXTRA)

     `priceOf(n)` is the caller's counted price for n pieces (its service and wood). Integer cents only. */
  function agreedCountedCents(agreedCents, agreedPieces, countedPieces, priceOf) {
    var counted = Math.max(0, Math.floor(Number(countedPieces) || 0));
    var countPrice = typeof priceOf === 'function' ? Math.round(Number(priceOf(counted)) || 0) : null;
    var out = { cents: countPrice, basis: 'COUNT', agreed_cents: null, agreed_pieces: null, counted_pieces: counted,
      count_cents: countPrice, extra_pieces: 0, extra_cents: 0, short_pieces: 0 };
    if (agreedCents === null || agreedCents === undefined || agreedCents === '') return out;
    var agreed = Math.round(Number(agreedCents));
    if (!isFinite(agreed) || agreed < 0) return out;
    var pieces = Math.floor(Number(agreedPieces) || 0);
    out.agreed_cents = agreed;
    out.agreed_pieces = pieces > 0 ? pieces : null;
    out.cents = agreed;
    out.basis = 'AGREED';
    if (agreed === 0 || !(pieces > 0)) return out;
    if (counted <= pieces) {
      out.short_pieces = pieces - counted;
      return out;
    }
    var extra = typeof priceOf === 'function'
      ? Math.max(0, Math.round(Number(priceOf(counted)) || 0) - Math.round(Number(priceOf(pieces)) || 0)) : 0;
    out.extra_pieces = counted - pieces;
    out.extra_cents = extra;
    out.cents = agreed + extra;
    out.basis = 'AGREED_PLUS_EXTRA';
    return out;
  }

  /* SPLIT PAYMENT (split-pay-1, Ansel Dalvane 11/24: "A customer split his payment with cash and Venmo. Make it on the
     app to where I can enter that in."). ONE implementation, run by the phone (offline) and the server alike.

     `lines` are what the customer handed over each way, tip included ([{ method, cents }], CASH | CHECK | VENMO | ZELLE).
     The tip is said once. It comes out of the CASH first (a cash tip is in the driver's hand, owner rule 10/11), then a
     check, then Venmo, then Zelle: a tip that went to an HSF account is money HSF holds for him (tip-truth.mjs).
     What is left of each line is HSF's part of the price (`amount_cents`), and those parts are what the books count.

     With `dueCents` the lines must add up to what is owed plus the tip, and `difference_cents` says by how much they
     do not (positive = more than owed + tip). Same method twice is one line. Integer cents only. */
  var SPLIT_METHODS = ['CASH', 'CHECK', 'VENMO', 'ZELLE'];
  var SPLIT_TIP_ORDER = ['CASH', 'CHECK', 'VENMO', 'ZELLE'];
  function splitPayment(lines, tipCents, dueCents) {
    var problem = null, byMethod = {}, order = [];
    (Array.isArray(lines) ? lines : []).forEach(function (l) {
      var m = String((l && l.method) || '').toUpperCase().trim();
      var raw = l ? (l.cents !== undefined ? l.cents : l.gross_cents) : null;
      if (raw === null || raw === undefined || raw === '') return;
      var c = Math.round(Number(raw));
      if (SPLIT_METHODS.indexOf(m) === -1) { problem = problem || 'BAD_METHOD'; return; }
      if (!isFinite(c) || c < 0) { problem = problem || 'BAD_AMOUNT'; return; }
      if (!Object.prototype.hasOwnProperty.call(byMethod, m)) { byMethod[m] = 0; order.push(m); }
      byMethod[m] += c;
    });
    var tip = Math.round(Number(tipCents) || 0);
    if (!isFinite(tip) || tip < 0) { tip = 0; problem = problem || 'BAD_AMOUNT'; }
    var parts = order.filter(function (m) { return byMethod[m] > 0; }).map(function (m) {
      return { method: m, gross_cents: byMethod[m], tip_cents: 0, amount_cents: byMethod[m] };
    });
    if (!problem && parts.length < 2) problem = 'NEEDS_TWO';
    var left = tip;
    SPLIT_TIP_ORDER.forEach(function (m) {
      parts.forEach(function (p) {
        if (p.method !== m || left <= 0) return;
        var t = Math.min(left, p.gross_cents);
        p.tip_cents = t; p.amount_cents = p.gross_cents - t; left -= t;
      });
    });
    if (!problem && left > 0) problem = 'TIP_TOO_BIG';
    var total = 0, amount = 0, kept = 0;
    parts.forEach(function (p) { total += p.gross_cents; amount += p.amount_cents; if (p.method === 'CASH') kept += p.tip_cents; });
    var due = dueCents === null || dueCents === undefined || dueCents === '' ? null : Math.round(Number(dueCents));
    var expected = due === null || !isFinite(due) ? null : due + tip;
    var diff = expected === null ? null : total - expected;
    if (!problem && diff !== null && diff !== 0) problem = 'DOES_NOT_ADD_UP';
    return {
      ok: !problem, problem: problem, parts: parts,
      total_cents: total, amount_cents: amount, tip_cents: tip,
      tip_kept_cents: kept, tip_hsf_holds_cents: tip - left - kept,
      expected_cents: expected, difference_cents: diff
    };
  }

  /* ONE SENIOR DELIVERY IS 165 PIECES FROM THE SENIOR PILE (loading-clarity-1, owner Bray 2026-11-24 noon).

     "We also set the senior wood aside. There are severe problems with this senior feature, considering the planning
     of delivering it and also the amount." A Senior is 3.1 Juniors for the season (senior-3-1), brought in SENIOR_LOADS
     deliveries, so ONE delivery is 3.1 / 3 of a Junior: 165 pieces of secondary wood (160 a Junior, rev 9), from the
     one shared SENIOR pile, every delivery, even when an earlier one was a little more. Never a generic Junior (160)
     and never the season (3.1 Juniors, ~496). `packages` is the delivery's own wood's list (packagesForWood); the
     secondary list gives 165. */
  function seniorDeliveryPieces(packages) {
    return packages && packages.JUNIOR && Number(packages.JUNIOR.count) > 0 ? seniorLoadCount(packages) : null;
  }
  /* The truck one Senior delivery takes, in Junior-equivalents: 3.1 / 3 = 1.033 (never 3.1). */
  function seniorDeliveryJe(packages) {
    return seniorJe(packages) / SENIOR_LOADS;
  }

  /* WHERE AND HOW MUCH TO LOAD, ONE PLAIN LINE PER CUSTOMER (loading-clarity-1, owner Bray 2026-11-24 noon).

       "It's many times unclear what pile they should be pulling from. Again, they should always be pulling from a
        trailer if it's in there. Unclear that they should have secondary or primary. They should always have
        secondary, by the way, unless we explicitly tell them."
       "For some of them, it's not clear when they should just be loading as much as possible and when they should
        be counting."

     WHERE, first rule that applies:
       SENIOR     a Senior delivery: the shared SENIOR pile, always (it is set aside; a Senior from anywhere else
                  leaves the pile wrong for the next one)
       PRIMARY    the order explicitly says primary (normal) wood: only HSF says that, never a default
       TRAILER    the office has marked the trailer has wood in it: pull from it first
       SECONDARY  everything else (DEFAULT_WOOD_TYPE)
     HOW MUCH, one mode per customer, said in one big line:
       COUNT      the exact pieces: a Senior (165, on any load), and every package or counted custom order on a load
                  that is counted (the last load, or a route with no barn plan)
       FILL       "load as much as fits": a fill-my-space order or a custom order with no piece estimate ("count what
                  you stack"), and every non-Senior customer on a load with another barn reload after it (NO_COUNT,
                  count.ts: more wood is fetched later, so counting it out is paid time that buys nothing)
     The phone builds the lines (each stop's own pieces in its own wood); the words live here, once.

     `lines`: [{ who, what, pieces (null = unknown), fill (fill my space), wood ('MEXICAN'|'NORMAL'|''),
                 senior: null | { load, of } }]
     `opts`:  { trailerHasWood, loadCount: 'COUNT' | 'NO_COUNT' | null }
     Returns the steps in the order to do them: Seniors first (their own pile, counted), then counts, then fills. */
  var LOAD_SOURCE_WORDS = { TRAILER: 'the TRAILER', SENIOR: 'the SENIOR pile', SECONDARY: 'SECONDARY', PRIMARY: 'PRIMARY' };
  function loadSourceOf(line, trailerHasWood) {
    if (line && line.senior) return 'SENIOR';
    if (normalizeWoodType(line && line.wood) === 'NORMAL') return 'PRIMARY';
    if (trailerHasWood) return 'TRAILER';
    return 'SECONDARY';
  }
  function loadingSteps(lines, opts) {
    var o = opts || {};
    var trailer = !!o.trailerHasWood;
    var beforeReload = o.loadCount === 'NO_COUNT';
    var seniors = [], counts = [], fills = [], merged = {}, mergedOrder = [];
    (lines || []).forEach(function (l) {
      if (!l) return;
      var src = loadSourceOf(l, trailer);
      var pieces = Math.round(Number(l.pieces));
      var known = isFinite(pieces) && pieces > 0 && l.pieces !== null && l.pieces !== undefined && l.pieces !== '';
      if (l.senior) {
        seniors.push({ mode: 'COUNT', source: 'SENIOR', pieces: known ? pieces : null, who: [l.who || ''],
          headline: known ? 'COUNT ' + pieces + ' from the SENIOR pile' : 'COUNT from the SENIOR pile',
          detail: 'Senior delivery' + (l.senior.load ? ' ' + l.senior.load + ' of ' + (l.senior.of || SENIOR_LOADS) : '') +
            (l.who ? ' for ' + l.who : '') + '. Only from the Senior pile, and exactly ' + (known ? pieces : 'the count') +
            ', even if the last one was more.' });
        return;
      }
      if (l.fill || !known) {
        fills.push({ mode: 'FILL', source: src, pieces: null, who: [l.who || ''],
          headline: 'FILL the truck from ' + LOAD_SOURCE_WORDS[src] + ', count what you stack',
          detail: (l.who ? l.who + ': ' : '') + (l.fill ? 'fill my space. ' : 'no piece count on this order. ') +
            'Load as much as fits, and count every piece you stack.' });
        return;
      }
      if (beforeReload) {
        if (!merged[src]) { merged[src] = { mode: 'FILL', source: src, pieces: null, who: [], need: 0, parts: [] }; mergedOrder.push(src); }
        merged[src].who.push(l.who || '');
        merged[src].need += pieces;
        merged[src].parts.push((l.who ? l.who + ' ' : '') + '(' + (l.what ? l.what + ', ' : '') + 'about ' + pieces + ')');
        return;
      }
      counts.push({ mode: 'COUNT', source: src, pieces: pieces, who: [l.who || ''],
        headline: 'COUNT ' + pieces + ' from ' + LOAD_SOURCE_WORDS[src],
        detail: (l.who ? l.who + (l.what ? ' (' + l.what + ')' : '') + '. ' : '') + 'Count every piece onto the truck.' });
    });
    var fillAll = mergedOrder.map(function (src) {
      var m = merged[src];
      return { mode: 'FILL', source: src, pieces: null, who: m.who, need: m.need,
        headline: 'FILL the truck from ' + LOAD_SOURCE_WORDS[src],
        detail: 'For ' + m.parts.join(' and ') + '. You come back to the barn for more later, so no count here.' };
    });
    var steps = seniors.concat(counts, fillAll, fills);
    steps.forEach(function (s, i) {
      s.n = i + 1;
      if (s.source === 'TRAILER') s.detail += ' When the trailer is empty, finish from SECONDARY.';
    });
    return steps;
  }
  /* The office's one line (Operator TODAY): the rules every load follows. */
  function loadingRulesWords(opts) {
    var o = opts || {};
    var sp = Math.round(Number(o.seniorPieces));
    return [
      o.trailerHasWood ? 'Trailer has wood: drivers pull from the TRAILER first' : 'Trailer: empty',
      'Seniors: ' + (isFinite(sp) && sp > 0 ? sp + ' pieces' : 'a third of the Senior') + ' from the SENIOR pile, every delivery',
      'Secondary wood unless the order says primary',
      'COUNT the pieces; FILL only for fill-my-space or a load before a reload'
    ];
  }

  var api = {
    seniorDeliveryPieces: seniorDeliveryPieces,
    seniorDeliveryJe: seniorDeliveryJe,
    LOAD_SOURCE_WORDS: LOAD_SOURCE_WORDS,
    loadSourceOf: loadSourceOf,
    loadingSteps: loadingSteps,
    loadingRulesWords: loadingRulesWords,
    agreedCountedCents: agreedCountedCents,
    WOOD_TYPES: WOOD_TYPES,
    DEFAULT_WOOD_TYPE: DEFAULT_WOOD_TYPE,
    woodOrDefault: woodOrDefault,
    normalizeWoodType: normalizeWoodType,
    packagesForWood: packagesForWood,
    woodMatters: woodMatters,
    roundHalfUp: roundHalfUp,
    toCents: toCents,
    fromCents: fromCents,
    dumpedTotalCents: dumpedTotalCents,
    dumpDiscountApplies: dumpDiscountApplies,
    isDumpedAtDoor: isDumpedAtDoor,
    discountedCents: discountedCents,
    serviceTotalCents: serviceTotalCents,
    customTotalCents: customTotalCents,
    customSegment: customSegment,
    customSegmentLabel: customSegmentLabel,
    customRateCents: customRateCents,
    betterValue: betterValue,
    SENIOR_PRICE_CENTS: SENIOR_PRICE_CENTS,
    SENIOR_PRICES_BEFORE_CENTS: SENIOR_PRICES_BEFORE_CENTS,
    isSeniorPriceCents: isSeniorPriceCents,
    SENIOR_LOADS: SENIOR_LOADS,
    SENIOR_JUNIOR_EQUIVALENTS: SENIOR_JUNIOR_EQUIVALENTS,
    seniorJe: seniorJe,
    seniorPriceCents: seniorPriceCents,
    seniorTotalCount: seniorTotalCount,
    seniorLoadCount: seniorLoadCount,
    EXTRA_WORK_DEFAULT_RATE_CENTS: EXTRA_WORK_DEFAULT_RATE_CENTS,
    extraWorkCents: extraWorkCents,
    minutesWords: minutesWords,
    SPLIT_METHODS: SPLIT_METHODS,
    splitPayment: splitPayment
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) (global.HSF = global.HSF || {}).pricing = api;
})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : this));
