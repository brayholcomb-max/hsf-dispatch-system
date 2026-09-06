/* WHAT ACTUALLY HAPPENED AT ONE CUSTOMER (5.0H.61).

   THE FAILURE THIS EXISTS TO REMOVE. Until this pass every business fact about
   a stop — the wood was delivered, this is how they paid, the stop is finished —
   left the phone in a single burst from a single tap. On 5 September a driver
   reached both customers, followed the sent route exactly, and never made that
   tap. $885 of booked work recorded nothing at all, and the day's own diagnosis
   was "Running behind — 320 minutes".

   5.0H.60 added a question on the phone before ordinary workflow advances past
   an unresolved customer. That is worth having and it is not enough. A local UI
   guard is a guard on ONE phone running ONE build: an old cached bundle, a
   second phone, a driver who closes the app, or a bug in the guard itself all
   walk straight past it. The server has to be able to reach its own conclusion
   from facts it holds, and this is where that conclusion is drawn.

   THE RULE EVERYTHING HERE OBEYS:

     PARKED PROVES THE DRIVER REACHED THE CUSTOMER.
     IT DOES NOT PROVE THE WOOD WAS DELIVERED AND IT DOES NOT PROVE PAYMENT.

   So there is no state that means "probably delivered". Either a DELIVERED
   event exists or the delivery is unanswered, and the words on the Operator's
   screen say which.

   WHY CLIENT TIME DECIDES ORDER. `server_received_at` is when the event
   arrived, not when it happened. A driver who works two customers in a tunnel
   and reconnects at the barn delivers a batch whose receipt order says nothing
   about the day. `client_created_at` is the phone's own clock: not authoritative
   for billing, but the only honest answer to "which happened first". */

export const STOP_OUTCOMES = [
  'EN_ROUTE',
  'PARKED_IN_PROGRESS',
  'LEFT_OPEN',
  'DELIVERED_CLOSEOUT_OPEN',
  'PAYMENT_RECORDED_CLOSEOUT_OPEN',
  'MOVED_ON_EXCEPTION',
  'COMPLETE'
];

/* How far through the day a state is. Used to pick one answer when several are
   true at once — a stop can be both "declared moved on" and "delivered", and
   the delivery is the more advanced fact. */
const RANK = {
  EN_ROUTE: 0,
  PARKED_IN_PROGRESS: 1,
  LEFT_OPEN: 2,
  MOVED_ON_EXCEPTION: 3,
  DELIVERED_CLOSEOUT_OPEN: 4,
  PAYMENT_RECORDED_CLOSEOUT_OPEN: 5,
  COMPLETE: 6
};
export const outcomeRank = (state) => (RANK[state] === undefined ? -1 : RANK[state]);

export const ARRIVAL_EVENTS = ['ARRIVED', 'PARKED'];

/* THE WORDS HARLAN READS, and the action each one actually needs. Deliberately
   not the enum: "running late" was the answer to every one of these before, and
   it sent him to ask the wrong question. */
export const OUTCOME_WORDS = {
  EN_ROUTE: { label: 'On the way', action: null },
  PARKED_IN_PROGRESS: { label: 'At the customer now', action: null },
  LEFT_OPEN: {
    label: 'CUSTOMER LEFT OPEN',
    action: 'ASK DRIVER: delivery outcome not recorded'
  },
  DELIVERED_CLOSEOUT_OPEN: {
    label: 'DELIVERED RECORDED',
    action: 'DELIVERED RECORDED: payment/closeout still needed'
  },
  PAYMENT_RECORDED_CLOSEOUT_OPEN: {
    label: 'PAYMENT RECORDED',
    action: 'PAYMENT RECORDED: finish closeout'
  },
  MOVED_ON_EXCEPTION: {
    label: 'COULD NOT FINISH',
    action: 'CUSTOMER LEFT OPEN: the driver said why'
  },
  COMPLETE: { label: 'Finished', action: null }
};

/* Order events by when the PHONE says they happened, falling back to receipt. */
export function inClientOrder(events) {
  const at = (e) => Date.parse(e.client_created_at || e.server_received_at || '') || 0;
  return [...(events || [])].sort((a, b) => at(a) - at(b));
}

const has = (events, type) => events.some((e) => e.event_type === type);

/* THE CLASSIFIER. Pure: it takes facts and returns a conclusion, so a test can
   hand it any shape of day without a database.

     stop        { status, stop_sequence }
     events      completion_events for this stop
     movedOn     did this driver demonstrably work a LATER customer after this
                 one — a later PARKED, a later load, or the route ending
     dayIsPast   the business date has rolled past this route's date */
export function classifyStop({ stop = {}, events = [], movedOn = false, dayIsPast = false } = {}) {
  const ordered = inClientOrder(events);

  const complete = has(ordered, 'COMPLETE') || String(stop.status) === 'COMPLETE';
  const delivered = has(ordered, 'DELIVERED');
  const paid = has(ordered, 'PAYMENT');
  const arrived = ordered.some((e) => ARRIVAL_EVENTS.indexOf(e.event_type) !== -1);

  /* A DECLARED MOVE-ON, which is the 5.0H.60 dialog's answer reaching the
     server. Only the driver's own explicit "I could not finish them" counts —
     an EXCEPTION raised for a damaged fence is not a statement about whether
     the delivery happened. */
  const movedOnEvent = ordered.find((e) =>
    e.event_type === 'EXCEPTION' && exceptionType(e) === 'DRIVER_MOVED_ON');

  let state;
  if (complete) state = 'COMPLETE';
  else if (paid) state = 'PAYMENT_RECORDED_CLOSEOUT_OPEN';
  else if (delivered) state = 'DELIVERED_CLOSEOUT_OPEN';
  else if (movedOnEvent) state = 'MOVED_ON_EXCEPTION';
  else if (!arrived) state = 'EN_ROUTE';
  /* ARRIVED, NOTHING RECORDED, AND THE DRIVER HAS DEMONSTRABLY GONE. This is
     Conrad's Saturday exactly, and it is the one that costs money. */
  else if (movedOn || dayIsPast) state = 'LEFT_OPEN';
  else state = 'PARKED_IN_PROGRESS';

  const words = OUTCOME_WORDS[state] || { label: state, action: null };

  return {
    state,
    rank: outcomeRank(state),
    words: words.label,
    action: words.action,
    /* THE TWO QUESTIONS, ANSWERED SEPARATELY AND NEVER INFERRED FROM EACH
       OTHER. `null` means unanswered, which is a real answer and the honest
       one for a stop that was only ever parked at. */
    delivery_recorded: delivered || complete ? true : null,
    payment_recorded: paid || complete ? true : null,
    closeout_done: complete,
    arrived,
    moved_on_to_a_later_customer: !!movedOn,
    driver_said_so: !!movedOnEvent,
    moved_on_reason: movedOnEvent ? exceptionMessage(movedOnEvent) : null,
    first_arrival_at: firstOf(ordered, ARRIVAL_EVENTS),
    delivered_at: firstOf(ordered, ['DELIVERED']),
    payment_at: firstOf(ordered, ['PAYMENT']),
    completed_at: firstOf(ordered, ['COMPLETE']),
    event_sequence: ordered.map((e) => e.event_type)
  };
}

/* A stop needs Harlan's attention when the wood or the money is unanswered, or
   when the day's work was never closed out. COMPLETE and the two "still moving"
   states do not. */
export const needsAttention = (state) =>
  ['LEFT_OPEN', 'DELIVERED_CLOSEOUT_OPEN', 'PAYMENT_RECORDED_CLOSEOUT_OPEN',
   'MOVED_ON_EXCEPTION'].indexOf(state) !== -1;

function firstOf(ordered, types) {
  const e = ordered.find((x) => types.indexOf(x.event_type) !== -1);
  return e ? (e.client_created_at || e.server_received_at || null) : null;
}

function payload(e) {
  if (e && e.payload && typeof e.payload === 'object') return e.payload;
  try { return JSON.parse((e && e.event_payload_json) || '{}'); } catch { return {}; }
}
function exceptionType(e) { return String(payload(e).type || ''); }
function exceptionMessage(e) { return payload(e).message || null; }
