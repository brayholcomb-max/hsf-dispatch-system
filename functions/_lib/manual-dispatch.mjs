/* THE MANUAL DRIVER TEXT (5.0H.54, Parts 6-9).
 *
 * When the app is unreachable, HSF still delivers: Harlan opens the order Sheet,
 * decides who takes whom, and texts each driver their stops. That has always
 * been possible. What it lacked was a STANDARD — so two different Saturdays
 * produced two different kinds of message, and a driver could end up ringing
 * the barn to ask what a customer had ordered.
 *
 * This builds one message per driver, and the rules it follows are the whole
 * point:
 *
 *   ONE MESSAGE, NUMBERED. Five customers is one text with five numbered stops,
 *   not five texts. A driver scrolling between messages at a driveway loses the
 *   order, and Harlan sending five is four more things to do in a morning that
 *   is already going wrong.
 *
 *   ONLY WHAT EXISTS. A blank line labelled "Access:" tells a driver nothing
 *   and makes the message longer. Absent facts are absent, not empty.
 *
 *   ONLY WHAT A DRIVER NEEDS. No order ids, no junior-equivalents, no optimizer
 *   words, no referral source, no email. A driver needs to find the house,
 *   deliver the right wood the right way, keep a promise, and take the money.
 *
 *   PROMISES SURVIVE. A customer who was told 8–10 is still owed 8–10 whether
 *   or not Cloudflare is up. Hard times are called out, not buried.
 *
 * This module builds text. It writes nothing, sends nothing, and knows nothing
 * about the network — which is the point, because it has to work on a morning
 * when the network is the thing that is broken.
 */

/* The order of a stop's lines is the order a driver needs them in: who and
   where first, then what, then when, then how to get in, then how to be paid. */
function stopLines(stop, n) {
  const out = [];
  out.push(n + '. ' + (stop.customer_name || 'Customer'));
  if (stop.address) out.push('   ' + stop.address);

  /* THE WOOD, in the words on the order. */
  const what = [];
  if (stop.package) what.push(String(stop.package).toLowerCase());
  if (stop.service) what.push(String(stop.service).toLowerCase());
  if (what.length) out.push('   ' + what.join(' · '));

  /* A PROMISE IS A PROMISE. `time_commitment` is something a customer was
     actually told; `time_window` is a preference. They are not the same and the
     message says which is which. */
  if (stop.time_commitment) out.push('   MUST BE ' + stop.time_commitment);
  else if (stop.time_window) out.push('   prefers ' + String(stop.time_window).toLowerCase());

  if (stop.placement_access) out.push('   ' + stop.placement_access);
  if (stop.phone) out.push('   ' + stop.phone);

  /* Money, only when there is something to say about it. */
  const money = [];
  if (stop.amount_due_display) money.push('$' + stop.amount_due_display);
  if (stop.payment_preference) money.push(String(stop.payment_preference).toLowerCase());
  if (money.length) out.push('   ' + money.join(' · '));

  return out;
}

/**
 * One driver's whole route, as a text message.
 *
 * `route` is { driver_name, stops: [...], reload_after? , note? }.
 * Returns a plain string — no markup, because it is going into a text.
 */
export function driverRouteText(route, opts = {}) {
  const lines = [];
  const day = opts.day_words ? ' — ' + opts.day_words : '';
  lines.push('HSF ROUTE' + day + (route.driver_name ? ' — ' + route.driver_name.toUpperCase() : ''));
  lines.push('');

  const stops = route.stops || [];
  stops.forEach((s, i) => {
    lines.push(...stopLines(s, i + 1));
    /* A RELOAD IS A STEP, IN THE ORDER IT HAPPENS — not a footnote. A driver
       who reads "back to the barn" only at the end has already driven past it. */
    if (s.reload_after) {
      lines.push('');
      lines.push('   → ' + (s.reload_after === 'BARN'
        ? 'Back to the barn and load again'
        : 'Reload at ' + s.reload_after));
    }
    lines.push('');
  });

  lines.push(stops.length
    ? 'Back to the barn after stop ' + stops.length + '.'
    : 'No stops on this route.');
  if (route.note) lines.push(route.note);
  lines.push('Text or call me if anything is wrong.');

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Every driver's message for a manual day, from the same order shapes the
 * `manual-day` endpoint returns.
 *
 * `assignment` is { driver_id → { driver_name, orders: [...] } }.
 */
export function manualDispatch(assignment, opts = {}) {
  return Object.keys(assignment).map((id) => {
    const a = assignment[id];
    return {
      driver_id: id,
      driver_name: a.driver_name || null,
      stop_count: (a.orders || []).length,
      text: driverRouteText({ driver_name: a.driver_name, stops: a.orders || [],
                              note: a.note || null }, opts)
    };
  });
}

/* WHAT A MANUAL DAY MUST NOT LOSE (Part 56).
 *
 * A manual message is allowed to be shorter than the app. It is not allowed to
 * drop a fact that changes whether the delivery is correct. This names those
 * facts once, so the check is the same everywhere it is made. */
export const MUST_REACH_DRIVER = [
  'customer_name', 'address', 'package', 'service'
];

/**
 * Does this message carry everything the customer is owed?
 * Returns [] when it does, or a list of what is missing and for whom.
 */
export function manualTextGaps(stops, text) {
  const gaps = [];
  for (const s of stops || []) {
    for (const f of MUST_REACH_DRIVER) {
      const v = s[f];
      if (v === null || v === undefined || v === '') {
        gaps.push({ who: s.customer_name || s.order_id, missing: f, why: 'not on the order' });
        continue;
      }
      if (String(text).indexOf(String(v)) === -1 &&
          String(text).toLowerCase().indexOf(String(v).toLowerCase()) === -1) {
        gaps.push({ who: s.customer_name || s.order_id, missing: f, why: 'not in the message' });
      }
    }
    /* A HARD TIME IS THE ONE A CUSTOMER WILL NOTICE. */
    if (s.time_commitment && String(text).indexOf(s.time_commitment) === -1) {
      gaps.push({ who: s.customer_name, missing: 'time_commitment', why: 'promise not in the message' });
    }
  }
  return gaps;
}
