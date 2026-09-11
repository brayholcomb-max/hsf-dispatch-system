/* IS THERE MONEY TO COLLECT AT THIS DOOR? (5.0H.79)
 *
 * Saturday carries a complimentary 220-piece make-good. The amount on it was
 * correctly zero, and the Driver app showed the ordinary payment step anyway:
 * "Amount due $0.00", then "How did they pay?", then five collection methods,
 * with the step gate refusing to continue until he picked one. The only
 * plausible pick is UNPAID — so a delivery HSF chose to give away would have
 * been recorded as a customer who did not pay.
 *
 * THE FIX HAD TO BE A STATE, NOT A TEST AT RENDER TIME. The obvious repair is
 * `if (due === 0) skip`, and that is the same class of mistake as the bug: it
 * derives a business rule from whatever the display layer is holding, which
 * here is a dollar STRING whose "0.00" reads as truthy.
 *
 * So this suite is mostly about the edges, because the happy path was never
 * the problem:
 *
 *   - an UNKNOWN price must not read as free;
 *   - the rule must not be keyed on service_recovery_id, or the next free
 *     delivery that is not a make-good asks a customer for nothing;
 *   - a route approved BEFORE this release must behave identically.
 */

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

const m = await import('../../functions/_lib/payment-obligation.mjs');

console.log('\n== zero is free only when a person decided it ==');
{
  /* THE CASE THAT NEARLY SHIPPED. An uncounted CUSTOM order ("keep stacking
     until the customer says stop") has no price until the pieces are counted,
     so it prices to exactly zero on the CUSTOM formula. The first version of
     this rule was "exactly zero is free", which would have removed the payment
     step from a paying customer's order and — because the phone reads the
     frozen decision before the live count — never asked the driver to collect
     even after he had counted 150 pieces. money-zero-due.test.mjs names this
     case in its first line; this is the line that keeps it from recurring. */
  eq('an uncounted CUSTOM order is NOT free', m.paymentObligationFor(0, 'CUSTOM_FORMULA'), m.PAYMENT_DUE);
  eq('a deliberately free delivery owes nothing',
     m.paymentObligationFor(0, 'ORDER_TOTAL_OVERRIDE'), m.NO_PAYMENT_DUE);
  eq('a zero with no stated basis fails closed', m.paymentObligationFor(0), m.PAYMENT_DUE);
  /* A standard package that somehow prices to zero is a standards fault, not a
     gift. Nobody decided it. */
  eq('a standard package at zero is not a gift', m.paymentObligationFor(0, 'STANDARD'), m.PAYMENT_DUE);
  eq('a $295 Junior is collected', m.paymentObligationFor(29500, 'STANDARD'), m.PAYMENT_DUE);
  eq('an override above zero is collected', m.paymentObligationFor(15000, 'ORDER_TOTAL_OVERRIDE'), m.PAYMENT_DUE);
  eq('one cent is still money', m.paymentObligationFor(1, 'ORDER_TOTAL_OVERRIDE'), m.PAYMENT_DUE);

  /* THE ONE THAT MATTERS. An unpriced stop would send a driver to a paying
     customer's door with no way to take their money and no sign anything was
     wrong. Unknown fails closed to collecting. */
  eq('an unknown price is NOT free', m.paymentObligationFor(null), m.PAYMENT_DUE);
  eq('  nor is a missing one', m.paymentObligationFor(undefined), m.PAYMENT_DUE);
  eq('  nor is a broken one', m.paymentObligationFor(NaN), m.PAYMENT_DUE);
  eq('  nor is a nonsense string', m.paymentObligationFor('abc'), m.PAYMENT_DUE);

  /* A negative amount is a data fault, not a refund at the door. */
  eq('a negative amount is not a free delivery', m.paymentObligationFor(-100), m.PAYMENT_DUE);

  /* A DOLLAR STRING IS NOT A CENTS VALUE, and this is the shape that started
     the whole defect. `Number('0.00')` is 0, so a lenient version of this
     function would let a formatted DISPLAY value decide a business rule — and
     would do it correctly often enough that nobody noticed the one time it did
     not. Strings are refused outright, so a caller that has not converted yet
     fails closed to collecting instead of inventing a free delivery. */
  eq('a dollar string is refused, not coerced', m.paymentObligationFor('0.00'), m.PAYMENT_DUE);
  eq('  even a tidy one', m.paymentObligationFor('0'), m.PAYMENT_DUE);
  eq('  and a priced one', m.paymentObligationFor('295.00'), m.PAYMENT_DUE);
  eq('only a real number of cents can be free',
     m.paymentObligationFor(0, 'ORDER_TOTAL_OVERRIDE'), m.NO_PAYMENT_DUE);
}

console.log('\n== it is not keyed on the make-good ==');
{
  /* If the branch were keyed on service_recovery_id, this Saturday would work
     and the next free delivery of any other kind would ask a customer to pay
     nothing. The obligation knows only about money. */
  eq('a $0 override with no recovery is still free',
     m.paymentObligationFor(0, 'ORDER_TOTAL_OVERRIDE'), m.NO_PAYMENT_DUE);
  eq('a priced make-good is still collected',
     m.paymentObligationFor(30905, 'ORDER_TOTAL_OVERRIDE'), m.PAYMENT_DUE);

  eq('a recovery order is labelled a make-good',
     m.workKindFor({ service_recovery_id: 'rec_1' }), m.WORK_MAKE_GOOD);
  eq('an ordinary order is not', m.workKindFor({ service_recovery_id: null }), m.WORK_DELIVERY);
  eq('  and neither is a missing order', m.workKindFor(null), m.WORK_DELIVERY);

  /* THE DRIVER GETS A LABEL, NOT AN ID. A recovery id on a phone at a
     customer's house is a database key somebody could read aloud. */
  ok('the driver-facing line carries no id',
     !/rec_/.test(m.noPaymentLine(m.WORK_MAKE_GOOD)), m.noPaymentLine(m.WORK_MAKE_GOOD));
  ok('and says make-good when it is one',
     /MAKE-GOOD/.test(m.noPaymentLine(m.WORK_MAKE_GOOD)), m.noPaymentLine(m.WORK_MAKE_GOOD));
  ok('and does not when it is not',
     !/MAKE-GOOD/.test(m.noPaymentLine(m.WORK_DELIVERY)), m.noPaymentLine(m.WORK_DELIVERY));
}

console.log('\n== the helper reads the state, not a guess ==');
{
  ok('NO_PAYMENT_DUE is recognised', m.isNoPaymentDue(m.NO_PAYMENT_DUE) === true);
  ok('PAYMENT_DUE is not', m.isNoPaymentDue(m.PAYMENT_DUE) === false);
  /* An absent obligation is the legacy-route case and must not read as free. */
  ok('an absent obligation is not free', m.isNoPaymentDue('') === false);
  ok('  nor is an unknown one', m.isNoPaymentDue('SOMETHING_ELSE') === false);
  ok('  nor is undefined', m.isNoPaymentDue(undefined) === false);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
