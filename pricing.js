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
     website and the owner sell it at $1,199 ("three loads held in your name through March").
     The price is now one constant and nothing about the Junior can move it. What a Senior IS
     is three Junior-size deliveries: the customer owes the whole $1,199 once, at the first
     load, and loads two and three are deliveries owed, never another charge (senior-loads.mjs
     on money-authority-3; until that ships, a later load is entered as a Junior with a $0 override).
     `packages` is still accepted so no caller has to change shape; it is ignored on purpose. */
  var SENIOR_PRICE_CENTS = 119900;
  var SENIOR_LOADS = 3;
  function seniorPriceCents(packages) {
    return SENIOR_PRICE_CENTS;
  }
  /* Pieces across all three loads; one delivery is one Junior (seniorLoadCount). */
  function seniorTotalCount(packages) {
    return SENIOR_LOADS * packages.JUNIOR.count;
  }
  function seniorLoadCount(packages) {
    return packages.JUNIOR.count;
  }

  var api = {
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
    SENIOR_LOADS: SENIOR_LOADS,
    seniorPriceCents: seniorPriceCents,
    seniorTotalCount: seniorTotalCount,
    seniorLoadCount: seniorLoadCount
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) (global.HSF = global.HSF || {}).pricing = api;
})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : this));
