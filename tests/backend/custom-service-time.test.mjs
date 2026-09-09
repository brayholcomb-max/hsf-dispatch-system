/* HOW LONG A CUSTOM LOAD TAKES (5.0H.75, Phases 1-2).
 *
 * THE BUG THIS SUITE EXISTS FOR. `serviceMinutesForItems` read
 * `standards.packages.SOPHOMORE.pieces`, and the standards model has always
 * called that field `count`. The lookup returned 0, the guard below it failed,
 * and every CUSTOM order got the same flat 35 minutes — one piece or six
 * hundred. On the real Saturday that gave a 220-stick delivery the handling of
 * a token one and understated the day.
 *
 * AND WHY THE OBVIOUS FIX WAS WRONG. Correcting the field name would have
 * scaled handling from the Sophomore, which prices a Junior-sized custom order
 * at 70 minutes against an actual Junior's 55 — a 27% surcharge for describing
 * the same wood by the piece rather than by the package. Nobody decided that.
 *
 * So handling scales on the Junior-equivalent, through `juniorEquivalent`
 * itself: the same single conversion the owner settled on for load. Space and
 * time now come from one place.
 *
 * NOTHING BELOW HARD-CODES A MINUTE COUNT AS AN ORACLE. Each expectation is
 * derived from the assumptions and the standard, so a change to either moves
 * both sides and the assertion still means something.
 */

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });
const near = (l, a, b, tol, x) => ok(l + '  got=' + JSON.stringify(a),
  Math.abs(Number(a) - Number(b)) <= tol, x !== undefined ? x : { expected: b, tol });

const { serviceMinutesForItems, defaultAssumptions, juniorEquivalent } =
  await import('../../functions/_lib/optimizer/adapter.mjs');

const A = defaultAssumptions();
const std = (junior = 210) => ({
  packages: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 70 }, JUNIOR: { count: junior } },
  seniorSections: 3
});
const custom = (pieces, service = 'STACKED', s = std()) =>
  serviceMinutesForItems([{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service, A, s);
const pkg = (name, service = 'STACKED', s = std()) =>
  serviceMinutesForItems([{ package: name, quantity: 1 }], service, A, s);

/* The model, stated once, in the same terms the code uses. */
const arrival = A.arrivalOverheadMinutes;
const juniorHandling = A.serviceMinutesByPackage.JUNIOR - arrival;
const expected = (pieces, s = std()) =>
  Math.max(8, Math.round(arrival + juniorHandling * juniorEquivalent('CUSTOM', s, pieces)));

console.log('\n== the branch that never ran ==');
{
  /* THE REGRESSION ITSELF. Before 5.0H.75 every one of these was 35. */
  const sizes = [1, 20, 70, 210, 220, 420, 630];
  const answers = sizes.map((p) => custom(p));
  const distinct = new Set(answers).size;
  ok('a custom order is no longer one flat number whatever its size',
     distinct > 1, { sizes, answers });
  ok('  and it rises with the pieces',
     answers.every((v, i) => i === 0 || v >= answers[i - 1]), answers);
  ok('  strictly, once the sizes are meaningfully apart',
     custom(630) > custom(420) && custom(420) > custom(210), answers);
}

console.log('\n== a Junior’s worth of pieces costs exactly a Junior ==');
{
  /* THE ANCHOR. This is what makes the model coherent rather than arbitrary:
     describing the same wood by the piece instead of by the package must not
     change what it costs. */
  eq('210 pieces is a Junior', custom(210), pkg('JUNIOR'));
  eq('  and that is the model’s own answer', custom(210), expected(210));
}

console.log('\n== and it lands near the packages HSF already prices ==');
{
  near('20 pieces is about a Freshman', custom(20), pkg('FRESHMAN'), 2,
       { custom: custom(20), freshman: pkg('FRESHMAN') });
  /* Documented gap: a small load carries proportionally more handling than a
     big one, and this is a straight line through the Junior. Five minutes low
     at the Sophomore is the known, deliberate cost of having one conversion
     instead of two authorities and a fitted constant. */
  near('70 pieces is within five minutes of a Sophomore', custom(70), pkg('SOPHOMORE'), 5,
       { custom: custom(70), sophomore: pkg('SOPHOMORE') });
  ok('  and it is low rather than high, which is the safe direction for a quote',
     custom(70) <= pkg('SOPHOMORE'), { custom: custom(70), sophomore: pkg('SOPHOMORE') });
}

console.log('\n== every size follows the one formula ==');
for (const p of [1, 20, 70, 210, 220, 420, 630]) {
  eq('  ' + p + ' pieces', custom(p), expected(p));
}

console.log('\n== 220 sticks, which is the real one ==');
{
  const mins = custom(220);
  eq('is the formula’s answer', mins, expected(220));
  ok('  and is more than a Junior, because 220 is more than 210',
     mins > pkg('JUNIOR'), { mins, junior: pkg('JUNIOR') });
  ok('  but not much more', mins - pkg('JUNIOR') < 10, { mins, junior: pkg('JUNIOR') });
  /* The number the old code gave it, for the record. */
  ok('  and it is no longer the flat 35 the broken branch produced',
     mins !== 35, mins);
}

console.log('\n== dumped is quicker to unload and not quicker to park ==');
{
  for (const p of [70, 210, 220, 630]) {
    const st = custom(p, 'STACKED'), du = custom(p, 'DUMPED');
    ok('  ' + p + ' pieces dumped is quicker than stacked', du < st, { st, du });
    ok('    but never quicker than arriving', du >= Math.min(st, arrival - 2), { du, arrival });
  }
  /* The discount applies to handling only. */
  const st = custom(420), du = custom(420, 'DUMPED');
  near('  and the saving is the handling factor, not the whole visit',
       du, Math.round(arrival + (st - arrival) * A.dumpedServiceFactor), 2, { st, du });
}

console.log('\n== it follows the active Junior standard ==');
{
  /* THE OWNER'S RULE, APPLIED TO TIME AS WELL AS SPACE. A smaller Junior means
     220 sticks is a larger share of one, so it takes longer. */
  const at210 = custom(220, 'STACKED', std(210));
  const at200 = custom(220, 'STACKED', std(200));
  const at250 = custom(220, 'STACKED', std(250));
  ok('a smaller Junior makes the same pieces take longer', at200 > at210, { at200, at210 });
  ok('  and a larger Junior makes them quicker', at250 < at210, { at250, at210 });
  eq('  each following the formula at that standard', at200, expected(220, std(200)));
  eq('    and at that one', at250, expected(220, std(250)));

  /* A package whose size is physical must not move when the split changes. */
  eq('while an actual Junior package is unmoved by the piece standard',
     pkg('JUNIOR', 'STACKED', std(200)), pkg('JUNIOR', 'STACKED', std(250)));
}

console.log('\n== nothing pathological at the edges ==');
{
  ok('one piece is still a real visit', custom(1) >= 8, custom(1));
  eq('  and is essentially the arrival overhead', custom(1), expected(1));
  const zero = serviceMinutesForItems(
    [{ package: 'CUSTOM', quantity: 1, custom_pieces: 0 }], 'STACKED', A, std());
  /* Zero pieces falls back to the flat CUSTOM baseline rather than to nothing:
     a stop with no piece count is unknown, and unknown is not free. */
  ok('zero pieces does not become a free stop', zero >= 8, zero);
  const noStd = serviceMinutesForItems(
    [{ package: 'CUSTOM', quantity: 1, custom_pieces: 220 }], 'STACKED', A, null);
  ok('and with no standards at all it still returns a real duration',
     noStd >= 8, noStd);
}

console.log('\n== a mixed order adds its lines and arrives once ==');
{
  const mixed = serviceMinutesForItems([
    { package: 'JUNIOR', quantity: 1 },
    { package: 'CUSTOM', quantity: 1, custom_pieces: 210 }
  ], 'STACKED', A, std());
  const twoJuniors = serviceMinutesForItems(
    [{ package: 'JUNIOR', quantity: 2 }], 'STACKED', A, std());
  eq('a Junior plus a Junior’s worth of pieces is two Juniors', mixed, twoJuniors);
  ok('  which is less than two separate visits', mixed < pkg('JUNIOR') * 2,
     { mixed, twoVisits: pkg('JUNIOR') * 2 });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
