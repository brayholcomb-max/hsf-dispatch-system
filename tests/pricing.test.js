/* Regression tests for the v4 SMOOTH custom-order formula and money math.
   Run:  node tests/pricing.test.js
   No framework — exits non-zero on any failure. */

'use strict';
var P = require('../pricing.js');

var failures = 0;
function eq(label, actual, expected) {
  var ok = actual === expected;
  if (!ok) failures++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + '  got=' + actual + ' expected=' + expected);
}
function ok(label, cond) {
  if (!cond) failures++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label);
}

var CURRENT = {
  FRESHMAN: { count: 20, price: 39 },
  SOPHOMORE: { count: 70, price: 109 },
  JUNIOR: { count: 210, price: 295 }
};

/* THE PRICES THE BUSINESS ACTUALLY USES, not the ones this file used to
   compute. The website quotes these, and the owner's Revenue Track banks them:
   The $38.02 and $106.27 figures are both real 2026 deliveries,
   both paid at these figures. The old values (3803 / 10628 / 28763) rounded the
   discounted total instead of the discount, which disagreed with every one of
   those sources by a cent. */
console.log('--- dumped discount matches the website and the Revenue Track ---');
eq('$39 dumped  (a real 2026 delivery, paid)', P.dumpedTotalCents(P.toCents(39)), 3802);
eq('$109 dumped (a real 2026 delivery, paid)', P.dumpedTotalCents(P.toCents(109)), 10627);
eq('$295 dumped (website quote)', P.dumpedTotalCents(P.toCents(295)), 28762);
/* The rule itself, so a future edit cannot quietly go back to rounding the
   total: the discount is rounded half-up and subtracted. */
eq('the rule is discount-then-subtract', P.dumpedTotalCents(29500),
   29500 - P.roundHalfUp(29500 * 0.025));

console.log('--- smooth formula: the owner’s expected examples ---');
eq('20 = $39.00', P.customTotalCents(20, CURRENT), 3900);
eq('21 = $40.40', P.customTotalCents(21, CURRENT), 4040);
eq('56 = $89.40', P.customTotalCents(56, CURRENT), 8940);
eq('60 = $95.00', P.customTotalCents(60, CURRENT), 9500);
eq('69 = $107.60', P.customTotalCents(69, CURRENT), 10760);
eq('70 = $109.00', P.customTotalCents(70, CURRENT), 10900);
eq('71 ≈ $110.33', P.customTotalCents(71, CURRENT), 11033);
eq('190 ≈ $268.43', P.customTotalCents(190, CURRENT), 26843);
eq('200 ≈ $281.71', P.customTotalCents(200, CURRENT), 28171);
eq('209 ≈ $293.67', P.customTotalCents(209, CURRENT), 29367);
eq('210 = $295.00', P.customTotalCents(210, CURRENT), 29500);
eq('211 ≈ $296.40', P.customTotalCents(211, CURRENT), 29640);

console.log('--- every boundary ±1 ---');
eq('F-1 = 19', P.customTotalCents(19, CURRENT), P.roundHalfUp(19 * 3900 / 20));
eq('F-1 literal', P.customTotalCents(19, CURRENT), 3705);
eq('F = FP exactly', P.customTotalCents(20, CURRENT), 3900);
eq('F+1', P.customTotalCents(21, CURRENT), 4040);
eq('S-1 = 69', P.customTotalCents(69, CURRENT), 10760);
eq('S = SP exactly', P.customTotalCents(70, CURRENT), 10900);
eq('S+1 = 71', P.customTotalCents(71, CURRENT), 11033);
eq('J-1 = 209', P.customTotalCents(209, CURRENT), 29367);
eq('J = JP exactly', P.customTotalCents(210, CURRENT), 29500);
eq('J+1 = 211', P.customTotalCents(211, CURRENT), 29640);
eq('count 1', P.customTotalCents(1, CURRENT), 195);

console.log('--- monotonic non-decreasing across 1..3J, and never above the next package ---');
(function () {
  var mono = true, capped = true, prev = 0;
  for (var c = 1; c <= 3 * CURRENT.JUNIOR.count; c++) {
    var t = P.customTotalCents(c, CURRENT);
    if (t < prev) { mono = false; console.log('  monotonicity broken at ' + c + ': ' + t + ' < ' + prev); break; }
    prev = t;
    if (c < CURRENT.FRESHMAN.count && t > 3900) capped = false;
    if (c < CURRENT.SOPHOMORE.count && t > 10900) capped = false;
    if (c < CURRENT.JUNIOR.count && t > 29500) capped = false;
  }
  ok('monotonic over 1..' + (3 * CURRENT.JUNIOR.count), mono);
  ok('fewer pieces never cost more than the next full package', capped);
})();

console.log('--- custom + preselected dumped ---');
eq('60 dumped = 95.00 less 2.5%', P.dumpedTotalCents(P.customTotalCents(60, CURRENT)), 9500 - P.roundHalfUp(9500 * 0.025));
eq('60 dumped literal', P.dumpedTotalCents(P.customTotalCents(60, CURRENT)), 9262);
eq('120 base', P.customTotalCents(120, CURRENT), P.roundHalfUp(10900 + 50 * (29500 - 10900) / 140));
eq('120 base literal', P.customTotalCents(120, CURRENT), 17543);
eq('120 dumped literal', P.dumpedTotalCents(17543), 17543 - 439);

console.log('--- segments / marginal rates ---');
eq('segment 15', P.customSegment(15, CURRENT), 'UP_TO_F');
eq('segment 45', P.customSegment(45, CURRENT), 'F_TO_S');
eq('segment 100', P.customSegment(100, CURRENT), 'S_TO_J');
eq('segment 250', P.customSegment(250, CURRENT), 'ABOVE_JUNIOR');
eq('marginal rate 45 = $1.40/pc', Math.round(P.customRateCents(45, CURRENT)), 140);
eq('marginal rate 100 ≈ $1.33/pc', Math.round(P.customRateCents(100, CURRENT)), 133);

console.log('--- Better Value prompt ---');
(function () {
  var bv60 = P.betterValue(60, CURRENT);
  ok('60 pieces triggers (85% of 70 = 59.5)', !!bv60 && bv60.pkg === 'SOPHOMORE');
  eq('60: add pieces', bv60.addPieces, 10);
  eq('60: add cents ($14.00 more)', bv60.addCents, 1400);
  ok('59 pieces does not trigger', P.betterValue(59, CURRENT) === null);
  var bv17 = P.betterValue(17, CURRENT);
  ok('17 pieces → Freshman prompt', !!bv17 && bv17.pkg === 'FRESHMAN' && bv17.addPieces === 3);
  var bv180 = P.betterValue(180, CURRENT);
  ok('180 pieces → Junior prompt', !!bv180 && bv180.pkg === 'JUNIOR' && bv180.addPieces === 30);
  ok('178 (< 85% of 210) does not trigger', P.betterValue(178, CURRENT) === null);
  ok('215 (above Junior) does not trigger', P.betterValue(215, CURRENT) === null);
  ok('exactly 70 skips Sophomore, no Junior trigger', P.betterValue(70, CURRENT) === null);
})();

/* livefix-2 (owner 2026-10-02): Senior is a fixed price, never 3 x the Junior price ($1,199, then $1,299 from 2026-11-09,
   price-change-1). senior-3-1 (owner 2026-11-02):
   a Senior is 3.1 Juniors of wood in three deliveries, so its pieces are 3.1 x J and each load is a little more
   than a Junior (3.1 / 3 x J). These two expected 3 x J until 2026-11-04, when the deploy check caught them. */
console.log('--- Senior is a fixed price; its loads follow the Junior ---');
eq('senior price is $1,299 (price-change-1), not 3 x JP', P.seniorPriceCents(CURRENT), 129900);
eq('senior count across its three loads = 3.1 x J', P.seniorTotalCount(CURRENT), Math.round(3.1 * 210));
eq('one senior load = a little more than one Junior (3.1 / 3 x J)', P.seniorLoadCount(CURRENT), Math.round(3.1 / 3 * 210));

console.log('--- changed package settings propagate ---');
var CHANGED = {
  FRESHMAN: { count: 25, price: 45 },
  SOPHOMORE: { count: 80, price: 120 },
  JUNIOR: { count: 200, price: 280 }
};
eq('changed: F=25 → $45.00', P.customTotalCents(25, CHANGED), 4500);
eq('changed: 26 = 45 + 75/55', P.customTotalCents(26, CHANGED), P.roundHalfUp(4500 + 1 * (12000 - 4500) / 55));
eq('changed: 26 literal', P.customTotalCents(26, CHANGED), 4636);
eq('changed: S=80 → $120.00', P.customTotalCents(80, CHANGED), 12000);
eq('changed: 81', P.customTotalCents(81, CHANGED), P.roundHalfUp(12000 + 1 * (28000 - 12000) / 120));
eq('changed: 81 literal', P.customTotalCents(81, CHANGED), 12133);
eq('changed: J=200 → $280.00', P.customTotalCents(200, CHANGED), 28000);
eq('changed: 201', P.customTotalCents(201, CHANGED), 28140);
eq('changed: Junior price moves, Senior stays $1,299', P.seniorPriceCents(CHANGED), 129900);
(function () {
  var mono = true, prev = 0;
  for (var c = 1; c <= 3 * CHANGED.JUNIOR.count; c++) {
    var t = P.customTotalCents(c, CHANGED);
    if (t < prev) { mono = false; break; }
    prev = t;
  }
  ok('changed settings stay monotonic over 1..600', mono);
})();

console.log('--- exactness holds for odd-cent settings ---');
var ODD = { FRESHMAN: { count: 3, price: 1 }, SOPHOMORE: { count: 7, price: 3.33 }, JUNIOR: { count: 11, price: 5.55 } };
eq('odd: exactly F', P.customTotalCents(3, ODD), 100);
eq('odd: exactly S', P.customTotalCents(7, ODD), 333);
eq('odd: exactly J', P.customTotalCents(11, ODD), 555);

console.log('--- extra work by the hour (extra-work-hourly-1) ---');
eq('11/1 customer: $32/h x 73 min = $39 (nearest dollar)', P.extraWorkCents(3200, 73), 3900);
eq('$32/h x 60 min = $32', P.extraWorkCents(3200, 60), 3200);
eq('$32/h x 45 min = $24', P.extraWorkCents(3200, 45), 2400);
eq('$30/h x 1 min = $0.50 -> $1 (half up)', P.extraWorkCents(3000, 1), 100);
eq('$29/h x 1 min = $0.48 -> $0', P.extraWorkCents(2900, 1), 0);
eq('no minutes is $0', P.extraWorkCents(3200, 0), 0);
eq('a negative is $0', P.extraWorkCents(3200, -5), 0);
eq('no rate is $0', P.extraWorkCents(0, 73), 0);
eq('integer cents (always whole dollars)', P.extraWorkCents(3333, 77) % 100, 0);
eq('default rate $32', P.EXTRA_WORK_DEFAULT_RATE_CENTS, 3200);
eq('73 min in words', P.minutesWords(73), '1 h 13 min');
eq('45 min in words', P.minutesWords(45), '45 min');
eq('120 min in words', P.minutesWords(120), '2 h');

/* THE PRICE LIST FROM 2026-11-09 (price-change-1, owner Bray): $49 / $145 / $345, Senior $1,299. Each 2.5% still lands on
   an exact half-cent, so discount-then-subtract and rounding the total still differ by a cent; the website (index.html,
   Math.round(subtotal * 0.025 * 100) / 100 subtracted) gives the left column for every one, as it did at $39 / $109 / $295. */
console.log('--- the 11/9 price list ---');
var NEW_LIST = {
  FRESHMAN: { count: 20, price: 49 },
  SOPHOMORE: { count: 70, price: 145 },
  JUNIOR: { count: 210, price: 345 }
};
eq('$49 dumped', P.dumpedTotalCents(P.toCents(49)), 4777);
eq('$145 dumped', P.dumpedTotalCents(P.toCents(145)), 14137);
eq('$345 dumped', P.dumpedTotalCents(P.toCents(345)), 33637);
eq('$1,299 Senior dumped', P.dumpedTotalCents(P.SENIOR_PRICE_CENTS), 126652);
eq('the website\'s own float rule agrees at every new price', [49, 145, 345, 1299, 98, 290, 690].every(function (d) {
  var web = Math.round(d * 0.025 * 100) / 100;
  return Math.round((d - web) * 100) === P.dumpedTotalCents(d * 100);
}), true);
eq('20 pieces = $49', P.customTotalCents(20, NEW_LIST), 4900);
eq('70 pieces = $145', P.customTotalCents(70, NEW_LIST), 14500);
eq('210 pieces = $345', P.customTotalCents(210, NEW_LIST), 34500);
eq('140 pieces = $145 + 70 x ($200/140) = $245', P.customTotalCents(140, NEW_LIST), 24500);
eq('a Senior is $1,299 on the new list too', P.seniorPriceCents(NEW_LIST), 129900);
ok('a Senior priced $1,299 or sold at $1,199 is a Senior price', P.isSeniorPriceCents(129900) && P.isSeniorPriceCents(119900));
ok('  a Junior, a $0 delivery or nothing is not', !P.isSeniorPriceCents(34500) && !P.isSeniorPriceCents(29500) &&
  !P.isSeniorPriceCents(0) && !P.isSeniorPriceCents(null));
eq('the old Senior price is remembered, never priced from', P.SENIOR_PRICES_BEFORE_CENTS.join(), '119900');
eq('new list stays monotonic over 1..600', (function () {
  for (var n = 2; n <= 600; n++) if (P.customTotalCents(n, NEW_LIST) < P.customTotalCents(n - 1, NEW_LIST)) return n;
  return 0;
})(), 0);

if (failures) { console.error('\n' + failures + ' FAILURE(S)'); process.exit(1); }
console.log('\nALL PRICING TESTS PASS');
