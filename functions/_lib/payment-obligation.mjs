/* IS THERE MONEY TO COLLECT AT THIS DOOR? (5.0H.79)
 *
 * THE DEFECT THIS EXISTS FOR. Saturday carries a complimentary 220-piece
 * make-good. The amount on it is correctly zero, and the Driver app then showed
 * the ordinary payment step anyway: "Amount due $0.00", followed by "How did
 * they pay?" and five collection methods, with the step gate refusing to let
 * him continue until he picked one. The only plausible pick is UNPAID, so a
 * free delivery HSF chose to give away would have been recorded as a customer
 * who did not pay, complete with a $0.00 receivable and "Payment: UNPAID $0.00"
 * in the completion message.
 *
 * Nothing about that is true. A $0 delivery is not unpaid. It is a delivery
 * with no payment due, and those are different facts about the world.
 *
 * WHY THIS IS A STATE AND NOT AN INFERENCE. The obvious repair is to test the
 * amount at render time — `if (due === 0) skip`. That is the same class of
 * mistake as the bug: it derives a business rule from whatever the display
 * layer happens to be holding, which in this app is a dollar STRING that a
 * truthiness test reads as present when it says "0.00". The obligation is
 * decided once, from the priced amount, frozen into the route snapshot beside
 * the amount itself, and shipped to the phone with the route. The phone reads a
 * decision; it does not make one.
 *
 * WHY IT IS NOT KEYED ON service_recovery_id. A make-good is the reason HSF
 * knows about today, not the rule. Any legitimately free delivery must behave
 * the same way — a custom order that prices to zero, a full discount, a
 * correction to zero. Keying the branch on the recovery id would fix this
 * Saturday and leave the next free delivery asking a customer for nothing.
 */

/* Money is owed and the Driver collects it. */
export const PAYMENT_DUE = 'PAYMENT_DUE';

/* Nothing is owed. The Driver delivers and never opens a payment screen. */
export const NO_PAYMENT_DUE = 'NO_PAYMENT_DUE';

/**
 * THE ONE RULE, and the whole of it:
 *
 *   nothing is due if and only if the priced amount is EXACTLY zero.
 *
 * UNKNOWN IS NOT FREE, and this is the part worth being careful about. A price
 * that could not be computed arrives here as null, and the tempting reading —
 * "no amount, so nothing to collect" — would send a Driver to a paying
 * customer's door with no way to take their money and no sign that anything was
 * wrong. An unpriced stop still owes something; HSF simply does not yet know
 * what. So it fails closed to PAYMENT_DUE, where the Driver has every method
 * available and can record what actually happened.
 *
 * A negative amount is not a refund at the door either. It is a data fault, and
 * it is treated as unknown rather than quietly becoming a free delivery.
 */
export function paymentObligationFor(amountCents, basis) {
  /* CENTS, AS AN ACTUAL NUMBER, OR NOTHING (5.0H.79).
   *
   * This deliberately refuses a string, even one that would coerce cleanly.
   * `Number('0.00')` is 0, so accepting strings would let a DISPLAY value —
   * dollars, formatted, from the layer that started this whole defect — decide
   * a business rule, and it would do it silently and correctly often enough
   * that nobody would notice the one time it did not.
   *
   * A caller holding a string is a caller who has not converted yet. Failing
   * closed to PAYMENT_DUE makes that visible at the call site instead of
   * turning a paid delivery into a free one. */
  if (typeof amountCents !== 'number' || !Number.isFinite(amountCents)) return PAYMENT_DUE;
  if (amountCents !== 0) return PAYMENT_DUE;
  /* ZERO IS FREE ONLY WHEN A PERSON DECIDED IT (5.0H.79, found by this pass).

     The first version stopped at "exactly zero is free". But an UNCOUNTED
     CUSTOM order — "keep stacking until the customer says stop" — prices to
     exactly zero on the CUSTOM formula, because it has no price until the
     pieces are counted. That rule would have removed the payment step from a
     paying customer's order, and since the phone reads this decision before its
     live count, the driver would never have been asked to collect even after
     counting 150 pieces.

     `priceStop` already says where a price came from. A complimentary make-good,
     a full discount and a correction to $0 are all ORDER_TOTAL_OVERRIDE — a
     person set the total. A CUSTOM_FORMULA zero means "not yet known", and a
     STANDARD zero is a standards fault; neither is a gift. So both collect. */
  return basis === 'ORDER_TOTAL_OVERRIDE' ? NO_PAYMENT_DUE : PAYMENT_DUE;
}

export function isNoPaymentDue(obligation) {
  return String(obligation || '') === NO_PAYMENT_DUE;
}

/* WHAT KIND OF WORK THIS IS, in words the Driver's screen can use.
 *
 * The Driver needs to know a delivery is a make-good, because it changes what
 * he says at the door and it explains why nobody is paying him for it. He does
 * not need the recovery's database id, its reference sales value, or the
 * discount arithmetic that produced the zero — those are back-office concepts
 * and putting them on a phone at a customer's house invites a conversation
 * nobody wants to have.
 *
 * So the id decides the label here, once, and the id itself stays behind. */
export const WORK_DELIVERY = 'DELIVERY';
export const WORK_MAKE_GOOD = 'MAKE_GOOD';

export function workKindFor(order) {
  return (order && order.service_recovery_id) ? WORK_MAKE_GOOD : WORK_DELIVERY;
}

/* The sentence the Driver reads instead of a payment screen. Kept beside the
   state so a surface cannot invent its own wording for the same fact. */
export function noPaymentLine(workKind) {
  return workKind === WORK_MAKE_GOOD
    ? 'MAKE-GOOD — NO PAYMENT DUE'
    : 'NO PAYMENT DUE';
}
