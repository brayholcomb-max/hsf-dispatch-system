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

import { parseDeviation, CUSTOM_COUNT_REVIEW_PCT } from './custom-count-review.mjs';

const FINISHED = ['COMPLETE', 'COMPLETED', 'CANCELED', 'VOID'];
const dollars = (c) => (c === null || c === undefined) ? 'an unknown amount' : '$' + (Number(c) / 100).toFixed(2);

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

  /* A CUSTOM COUNT FAR FROM ITS ESTIMATE (LD-3 review flag). A review, not an alarm, and never
     closed by the delivery being over — the question is about a delivery that has happened. It
     changes nothing by itself; Lyle decides, then resolves it on PROBLEMS. */
  if (type === 'CUSTOM_COUNT_DEVIATION') {
    const f = parseDeviation(said);
    return {
      resolved_now: false, severity: 'WARN',
      title: 'CUSTOM COUNT FAR FROM THE ESTIMATE — ' + who,
      what: f
        ? who + ' was estimated at ' + f.estimate_pieces + ' pieces (' + dollars(f.estimate_cents) +
          '). The driver counted ' + f.counted_pieces + ' (' + f.percent_off + '% ' +
          (f.direction === 'UNDER' ? 'under' : 'over') + '), and the count priced it at ' +
          dollars(f.proposed_cents) + '.'
        : who + ': “' + (said || 'the final count is far from the estimate') + '”',
      evidence: 'Nothing was changed by this flag: the delivery and that price stand as the count ' +
        'made them. It is raised when a final count is more than ' + CUSTOM_COUNT_REVIEW_PCT +
        '% from the approved estimate, so a person looks. Resolve it on PROBLEMS once you have.',
      blocks: false,
      action: 'order-open', action_label: 'OPEN THIS DELIVERY',
      facts: f ? { estimate_pieces: f.estimate_pieces, estimate_cents: f.estimate_cents,
        counted_pieces: f.counted_pieces, proposed_cents: f.proposed_cents,
        percent_off: f.percent_off, direction: f.direction } : null
    };
  }

  /* AN AGREED PRICE AND A COUNT THAT DIFFER (price-photo-1, owner 2026-11-09; Lambeth 11/7). The driver collected by
     the agreed rule (pricing.js agreedCountedCents); the sentence carries both figures. A review of what a customer was
     charged, never closed by the delivery being over. */
  if (type === 'AGREED_PRICE_EXTRA' || type === 'AGREED_PRICE_SHORT') {
    return {
      resolved_now: false, severity: type === 'AGREED_PRICE_EXTRA' ? 'WARN' : 'INFO',
      title: (type === 'AGREED_PRICE_EXTRA' ? 'MORE PIECES THAN THE AGREED PRICE — ' : 'FEWER PIECES THAN THE AGREED PRICE — ') + who,
      what: said || who + '\u2019s count differs from the pieces the agreed price was for.',
      evidence: 'The agreed price on the order is what the driver collects for up to the pieces it was agreed for; ' +
        'extra pieces add their standard price. Nothing else was changed.',
      blocks: false,
      action: 'order-open', action_label: 'OPEN THIS DELIVERY'
    };
  }

  /* A PHONE STILL ON AN EARLIER DAY (driver-day-guard-1, 2026-10-06). The server kept what the
     phone sent and applied it nowhere; the message names the driver, the tap, its time and why it
     could not be placed. Nothing resolves it by itself: only the owner knows whether the hours on
     that day need it. */
  if (type === 'DRIVER_EVENT_QUARANTINED' || type === 'DAY_CLOSE_TIME_REFUSED') {
    return {
      resolved_now: false,
      severity: 'WARN',
      title: type === 'DAY_CLOSE_TIME_REFUSED'
        ? 'A RETURN TIME FROM THE WRONG DAY WAS NOT RECORDED'
        : 'A PHONE SENT A TAP FOR A DAY THAT WAS ALREADY OVER',
      what: said || 'A driver\u2019s phone sent something for an earlier day\u2019s route.',
      evidence: 'The phone was still holding an earlier day\u2019s route. HSF kept exactly what it sent ' +
        'and did not change any route, time or pay because of it.',
      blocks: false,
      action: null,
      action_label: 'Check that driver\u2019s hours for the day, then resolve this on PROBLEMS.'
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
