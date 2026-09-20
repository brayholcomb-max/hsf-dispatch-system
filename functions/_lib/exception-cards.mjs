/* WHAT IS ACTUALLY WRONG, AND WHAT TO DO ABOUT IT (P1, 2026-09-20).
 *
 * THE CARDS THIS REPLACES. Every driver-reported exception reached TODAY through one line:
 *
 *     add(severity, 'PROBLEM_' + type, type.replace(/_/g, ' '), customer + ' — ' + message)
 *
 * — an enum with its underscores taken out, and whatever free text happened to be attached. So
 * the owner's Sunday morning contained "DRIVER ISSUE — Mike Dollingham — Was told not to", a card that
 * names no problem, carries no evidence, says nothing about whether it blocks anything and offers
 * nothing to do. He reported exactly that: warnings that do not explain themselves, on customers
 * whose underlying problems had already been fixed.
 *
 * WHAT "Was told not to" ACTUALLY WAS. The Driver app asks "Why did you not ask?" when a driver
 * records a review as NOT ASKED, and mirrors the answer as a generic DRIVER_ISSUE exception. The
 * customer had told him not to bother asking for a review. Nothing was wrong with the delivery,
 * the money or the customer. It was never a problem, and it had been sitting on the owner's list
 * looking like one.
 *
 * THE CONTRACT EVERY CARD NOW KEEPS:
 *
 *   1. the exact problem, in words about this delivery
 *   2. the evidence HSF is reading it from
 *   3. whether it blocks anything
 *   4. the one next action
 *
 * AND A CARD THAT CANNOT MEET IT SAYS SO. The fallback below does not pretend: it states the
 * driver's own words, names the customer, and admits HSF does not know what kind of problem it
 * is — which is a true sentence, unlike a de-underscored enum pretending to be a diagnosis.
 *
 * STALE CARDS RESOLVE THEMSELVES. A card is a claim about the present. "Re-approve the route"
 * stopped being true the moment the day was delivered, so it is closed by evidence rather than
 * waiting for somebody to dismiss a problem that no longer exists.
 */

const FINISHED = ['COMPLETE', 'COMPLETED', 'CANCELED', 'VOID'];

/* Did the driver record this stop's review as NOT ASKED? Then a free-text "issue" on the same
   stop is the answer to "why did you not ask?", not a report of something going wrong. */
function reviewNotAsked(ctx) {
  const outcome = String((ctx && ctx.review_outcome) || '').toUpperCase();
  return outcome === 'NOT ASKED' || outcome === 'NOT_ASKED';
}

/* ONE EXCEPTION, DESCRIBED HONESTLY.
 *
 *   ex  : { id, type, severity, message, customer_name }
 *   ctx : { stop_status, order_status, route_date, today, review_outcome }
 */
export function describeException(ex, ctx = {}) {
  const who = ex.customer_name || 'this customer';
  const said = String(ex.message || '').trim();
  const type = String(ex.type || '').toUpperCase();
  const past = ctx.route_date && ctx.today && ctx.route_date < ctx.today;
  const delivered = FINISHED.includes(String(ctx.stop_status || '').toUpperCase()) ||
                    FINISHED.includes(String(ctx.order_status || '').toUpperCase());

  if (type === 'DRIVER_ISSUE' && reviewNotAsked(ctx)) {
    return {
      resolved_now: true,
      resolve_because: 'REVIEW_NOT_ASKED_IS_NOT_A_PROBLEM',
      severity: 'INFO',
      title: 'NO REVIEW ASKED FOR — ' + who,
      what: 'The driver did not ask ' + who + ' for a Google review.',
      evidence: said ? 'He gave the reason: “' + said + '”.' : 'No reason was given.',
      blocks: false,
      action: null,
      action_label: null
    };
  }

  if (type === 'ORDER_CHANGED_AFTER_APPROVAL' || type === 'ORDER_CHANGE_AFFECTS_PLAN') {
    /* A change to a plan that has already been carried out is history, not work. */
    if (delivered || past) {
      return {
        resolved_now: true,
        resolve_because: delivered ? 'ALREADY_DELIVERED' : 'DELIVERY_DATE_PASSED',
        severity: 'INFO',
        title: 'ORDER CHANGED BEFORE DELIVERY — ' + who,
        what: who + '’s order changed after the route was approved, and the delivery has ' +
          'since been made.',
        evidence: said || 'Recorded when the change was saved.',
        blocks: false, action: null, action_label: null
      };
    }
    return {
      resolved_now: false, severity: 'WARN',
      title: 'ROUTE IS OUT OF DATE — ' + who,
      what: who + '’s order changed after this route was approved, so the driver’s phone ' +
        'is carrying the old version.',
      evidence: said || 'The order was edited after approval.',
      blocks: true,
      action: 'go-routes', action_label: 'RE-APPROVE THE ROUTE'
    };
  }

  if (type === 'DRIVER_ISSUE' || type === 'DRIVER_REPORTED') {
    return {
      resolved_now: false,
      severity: String(ex.severity || 'WARN').toUpperCase() === 'CRITICAL' ? 'CRITICAL' : 'WARN',
      title: 'THE DRIVER REPORTED SOMETHING — ' + who,
      /* Deliberately not dressed up as a diagnosis. HSF has one free-text sentence from a phone
         and no idea what kind of problem it describes; saying so is more useful than a label. */
      what: 'At ' + who + '’s delivery the driver wrote: “' + (said || 'no detail') + '”.',
      evidence: 'HSF only has those words — it cannot tell whether this affects the customer, ' +
        'the money or nothing at all.',
      blocks: false,
      action: 'order-open', action_label: 'OPEN THIS DELIVERY'
    };
  }

  /* Anything with no description yet. Still better than an enum: it names the customer, quotes
     what was said, and is honest that the kind is unclassified. */
  return {
    resolved_now: false,
    severity: String(ex.severity || 'WARN').toUpperCase() === 'CRITICAL' ? 'CRITICAL' : 'WARN',
    title: type.replace(/_/g, ' ') + ' — ' + who,
    what: said ? who + ': “' + said + '”' : 'Something was flagged on ' + who + '’s delivery.',
    evidence: 'Reported as ' + type.replace(/_/g, ' ').toLowerCase() + '.',
    blocks: false,
    action: 'order-open', action_label: 'OPEN THIS DELIVERY'
  };
}
