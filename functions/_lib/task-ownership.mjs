/* WHOSE JOB IS THIS? (5.0H.72)
 *
 * The owner drew the line, and it is a line about WORK, not about secrets:
 *
 *   LYLE  runs the customer and delivery side. Routes, customers, texts he
 *         must send, decisions that change service.
 *   BRAY  owns the back office. Expenses, employee pay, payment
 *         reconciliation, manual catch-up, and HSF itself when it breaks.
 *
 * WHAT THIS IS NOT. It is not a permission system and it must never become
 * one. Lyle can open MONEY, read every number, and act on anything he likes.
 * What this decides is narrower and more useful: whose TODAY a piece of work
 * appears on as a thing they personally have to do.
 *
 * WHY IT IS SERVER-SIDE. Hiding a card with CSS leaves the badge counting it,
 * the overflow counting it, and the next screen that reads `needs_you`
 * counting it — so Lyle would still be told there are nine things needing him
 * while seeing six. Ownership has to be a property of the work, decided once,
 * where the work is assembled.
 *
 * THE ESCALATION RULE. Back-office work can become operational. Money nobody
 * has counted is Bray's problem on Tuesday; a customer who cannot receive a
 * delivery because of it is Lyle's problem today. Ownership therefore answers
 * with an owner AND a condition under which that owner changes, rather than
 * pretending the two sides never touch.
 */

export const OWNERS = { LYLE: 'OPERATOR', BRAY: 'BRAY' };

export const AREAS = {
  OPERATIONS: 'OPERATIONS',
  FINANCIAL_BACK_OFFICE: 'FINANCIAL_BACK_OFFICE',
  SYSTEM_MAINTENANCE: 'SYSTEM_MAINTENANCE',
  DRIVER_EXECUTION: 'DRIVER_EXECUTION',
  /* ASKING DRIVERS IS BRAY'S (owner rule 2026-10-11, operator-release-b-1): asking drivers for availability and
     texting them. The barn, the routes and the exceptions stay Lyle's. Customer texting was in this area too until
     lyle-texts-1 (owner 2026-11-02: "I'm taking over text messages to prospects and customers starting now", Lyle,
     relayed by Bray): every customer text is OPERATIONS now, and this area is drivers only. */
  ASKS_AND_TEXTS: 'ASKS_AND_TEXTS'
};

/* Default owner per area. DRIVER_EXECUTION never reaches an Operator screen —
   it is on the phone of the person doing it — and is listed so that the map is
   the whole truth rather than the part that happens to be rendered. */
const AREA_OWNER = {
  OPERATIONS: OWNERS.LYLE,
  FINANCIAL_BACK_OFFICE: OWNERS.BRAY,
  SYSTEM_MAINTENANCE: OWNERS.BRAY,
  DRIVER_EXECUTION: null,
  ASKS_AND_TEXTS: OWNERS.BRAY
};

/* ---------------------------------------------------------------------------
   THE MAP.

   Every card type this endpoint can emit appears exactly once. A type that is
   missing is a type nobody decided about, so `areaOf` treats an unknown type
   as OPERATIONS and says so — the safe direction, because the worst outcome of
   guessing wrong here is Lyle seeing one card he could have been spared, and
   the worst outcome of guessing the other way is money nobody is watching.
   --------------------------------------------------------------------------- */
const AREA_BY_TYPE = {
  /* ---- the customer and the day: Lyle ---- */
  /* THE CONFIRMATION TEXT FOR A NEW ORDER IS LYLE'S (owner 2026-10-12, operator-release-b-3). Release B moved it to Bray with
     the rest of customer texting; the owner reversed that one: Lyle sends the confirmation, and for an order that needs a
     long-distance fee the confirmation itself carries the fee ("the fee has to be addressed first"). Every other customer
     text below stays Bray's. */
  CUSTOMER_MESSAGE_ACK: AREAS.OPERATIONS,
  /* THE DAY-BEFORE CUSTOMER TEXT IS LYLE'S AGAIN (lyle-texts-1, owner 2026-11-02: Lyle texts customers and prospects;
     it was Bray's from 2026-10-11). He approves the route it waits on, too. */
  CUSTOMER_MESSAGE_DAY_BEFORE: AREAS.OPERATIONS,
  /* TOMORROW'S CUSTOMER TIMES, WAITING ON THE ROUTE (5.0H.79F). The day-before
     texts only exist once a route is approved, so before that they were simply
     absent — Lyle saw nothing and could not know four texts were owed. This is
     the card that makes the absence visible, and approving the route is his. */
  CUSTOMER_TIMES_WAITING: AREAS.OPERATIONS,
  OBLIGATION_APPROVE_ROUTE: AREAS.OPERATIONS,
  OBLIGATION_REAPPROVE: AREAS.OPERATIONS,
  /* THE DAY-AFTER REVIEW IS THE PERSON WHO RAN THE DAY'S (P1, 2026-09-20).
   *
   * Every individual money card on a finished Saturday is back-office work and stays Bray's:
   * verifying a Zelle payment, counting cash in, chasing a customer who did not pay. But the
   * owner's report was not about any of those — it was that he finished a delivery day, opened
   * the app for the day-after review, and the app had nothing to say about the day he had just
   * run. That review is operational: it closes out the day, and the person who ran it is the
   * person holding the facts. The money detail inside it is still Bray's to action, and ownership
   * has never restricted reading anything.
   *
   * DAY CLOSE-OUT (owner 2026-10-12): the day review became the close-out, which is Bray's screen (the pay, the cash, the
   * reviews, the expense line). Lyle keeps only the cash card (CASH_HANDOVER) from it. */
  OBLIGATION_DAY_REVIEW: AREAS.FINANCIAL_BACK_OFFICE,
  /* DAY-AFTER TEXTS ARE LYLE'S (lyle-texts-1, owner 2026-11-02: every customer text is Lyle's). Until then they were
     Bray's, for the reasons below; the queue is still one server truth, so either of them can send one.
     (day-after-1, 2026-10-11:) The check-in, the review request and the
     thank-you are one job, with one owner: Bray. It is quality-and-reconciliation work, sent a day later,
     and the thing it produces is a complaint to act on rather than a decision about a delivery in flight.
     Lyle does not carry the card on his TODAY, but he can open Customer messages (More) and send any of
     them: the queue is one server truth keyed on the delivery, so a send by either of them clears it for
     both, and there is never a second task for the same delivery. */
  OBLIGATION_CUSTOMER_FOLLOW_UP: AREAS.OPERATIONS,
  /* P2R. A driver's correction is decided by whoever is running the day; a repair
     that needs approval is the day itself. A truck's capacity is Bray's question. */
  OBLIGATION_ORDER_CORRECTION_PROPOSED: AREAS.OPERATIONS,
  OBLIGATION_ROUTE_REPAIR_NEEDS_APPROVAL: AREAS.OPERATIONS,
  OBLIGATION_TRUCK_CAPACITY_CONCERN: AREAS.FINANCIAL_BACK_OFFICE,
  /* P3 — how many drivers Saturday needs is Lyle's call; a truck nobody has measured is Bray's
     errand. Same split as everything else: the day is operations, the fleet record is back office. */
  /* HOW MANY DRIVERS THE DAY NEEDS IS NOW BRAY'S TOO (owner rule 2026-10-11; was Lyle's): a short day is solved
     by asking drivers, which is his job. */
  OBLIGATION_DAY_STAFFING: AREAS.ASKS_AND_TEXTS,
  /* A referred customer whose referrer is not driving: the day is Lyle's. */
  OBLIGATION_REFERRER_NOT_DRIVING: AREAS.OPERATIONS,
  /* An order with no package: the customer is Lyle's to ask (intake-no-package-1). */
  OBLIGATION_NO_PACKAGE: AREAS.OPERATIONS,
  /* What intake could not settle about an arriving order (intake-hardening-1): Lyle confirms orders, so it is his. */
  OBLIGATION_ORDER_INTAKE_CHECK: AREAS.OPERATIONS,
  /* An address that needs a look before its day is sent (address-truth-1): Lyle confirms orders and sends days. */
  OBLIGATION_ADDRESS_CHECK: AREAS.OPERATIONS,
  OBLIGATION_GET_TRUCK_INFO: AREAS.SYSTEM_MAINTENANCE,
  /* The review side of the same job (day-after-1): thanking a reviewer and answering a poor review are texts to a
     customer, so Lyle's with the day-after texts (lyle-texts-1). Matching a reviewer to an order is bookkeeping and
     stays Bray's. */
  OBLIGATION_THANK_REVIEWER: AREAS.OPERATIONS,
  OBLIGATION_REVIEW_SERVICE_FOLLOW_UP: AREAS.OPERATIONS,
  OBLIGATION_MATCH_REVIEWER: AREAS.FINANCIAL_BACK_OFFICE,
  /* review-feed-1 (owner 2026-10-21): "Is '<reviewer>' <customer>?" for a review read from Google that HSF is not sure
     about is Lyle's: he knows the customers. One small card, YES / NO / SOMEONE ELSE. */
  OBLIGATION_CONFIRM_REVIEWER: AREAS.OPERATIONS,
  /* A DRIVER WHO DROPPED OUT IS BRAY'S (owner rule 2026-10-11; was Lyle's): he finds the replacement by asking
     drivers. Approving the repaired route (OBLIGATION_ROUTE_REPAIR_NEEDS_APPROVAL) stays Lyle's. */
  DRIVER_DROPPED_OUT: AREAS.ASKS_AND_TEXTS,
  /* notify-lyle-1: a driver who has not left the barn by the planned time is the day itself. */
  ROUTE_NOT_STARTED: AREAS.OPERATIONS,
  /* on-time-1 (owner 2026-11-06): a driver late to the barn, and the customer texts it calls for. The day and the
     customer texts are Lyle's (lyle-texts-1). */
  DRIVER_LATE_TO_BARN: AREAS.OPERATIONS,
  /* live-dispatch-1: a driver stalled 20+ minutes after his last stop. Shared with Bray (SHARED_TYPES). */
  DRIVER_STALLED: AREAS.OPERATIONS,
  /* ops-lane-1: shared with Bray (SHARED_TYPES below); filed under OPERATIONS for the feed. */
  REORDERS_DUE: AREAS.OPERATIONS,
  /* senior-loads-1 (owner 2026-11-02): a Senior's deliveries still owed ("Josh does have two more"). The customer
     and his day are Lyle's. */
  SENIOR_LOADS_LEFT: AREAS.OPERATIONS,
  /* senior-remaining-1 (owner 2026-11-03): the day-after text that says what is left of a Senior. A customer text: Lyle's. */
  SENIOR_REMAINING_TEXT: AREAS.OPERATIONS,
  PROBLEM_COMPLAINT: AREAS.OPERATIONS,
  PROBLEM_DAMAGE: AREAS.OPERATIONS,
  /* A CUSTOMER'S PROMISE AT RISK ON THE DAY (OCP1). The customer and the day are Lyle's. */
  PROMISE_AT_RISK: AREAS.OPERATIONS,
  /* ASKING DRIVERS IS LYLE'S (owner decision, OS1 2026-09-27; was Bray's under DO1): the driver
     stages of the day are operations, so the outreach card — who to ask, the words, the answers —
     sits on Lyle's TODAY beside the staffing answer it comes from. A confirmed driver's shift
     changing is still Bray's to follow up (below). */
  /* Release B (owner rule 2026-10-11) moves it back to Bray: he asks the drivers, by one group text. */
  OBLIGATION_DRIVER_OUTREACH: AREAS.ASKS_AND_TEXTS,
  OBLIGATION_DRIVER_SHIFT_CHANGED: AREAS.ASKS_AND_TEXTS,
  OBLIGATION_DRIVER_COMMITMENT_CHANGED: AREAS.ASKS_AND_TEXTS,
  /* A YES WITH NO START TIME ON A ROUTE (promise-arrival-1, production 2026-10-24): asking the driver what time he can be
     at the barn is asking a driver, which is Bray's (owner rule 2026-10-11). */
  OBLIGATION_DRIVER_START_ASSUMED: AREAS.ASKS_AND_TEXTS,
  /* First routes: ride-along with Lyle (owner 2026-10-17). Replaces DRIVER_NOT_TRAINED. */
  DRIVER_FIRST_ROUTES: AREAS.OPERATIONS,
  DRIVER_NOT_PAIRED: AREAS.OPERATIONS,
  AVAILABILITY_GAP: AREAS.ASKS_AND_TEXTS,
  BRING_LOAD: AREAS.OPERATIONS,
  DRIVER_CLOSEOUT_OPEN: AREAS.OPERATIONS,
  STOP_LEFT_UNFINISHED: AREAS.OPERATIONS,
  /* A PAST DAY HSF CANNOT CLOSE FROM ITS OWN EVIDENCE (5.0H.81E). Orders dated
     before today, still open, with no completion or delivery event anywhere:
     a day run off the app. Confirming what happened is historical bookkeeping,
     not a decision about a delivery in flight, so it is Bray's. */
  HISTORICAL_CLOSEOUT_NEEDED: AREAS.FINANCIAL_BACK_OFFICE,
  /* 5.0H.82: money truth is Bray's. An unmapped type falls to operations, which is
     Lyle, so each of these is named here or it would land on his TODAY. */
  PAYMENT_NEEDS_VERIFICATION: AREAS.FINANCIAL_BACK_OFFICE,
  /* money-texts-1: not paid, short, amount unknown (the verify pile's real problems). */
  PAYMENT_PROBLEMS: AREAS.FINANCIAL_BACK_OFFICE,
  HISTORICAL_DELIVERY_NEEDS_CONFIRMATION: AREAS.FINANCIAL_BACK_OFFICE,
  TRACKER_SYNC_MISSING: AREAS.FINANCIAL_BACK_OFFICE,
  MONEY_DATA_QUESTION: AREAS.FINANCIAL_BACK_OFFICE,
  SERVICE_RECOVERY_DUE: AREAS.OPERATIONS,
  CHECK_TEXTS: AREAS.OPERATIONS,
  /* quo-send-1: replies and undelivered texts through Quo, on Lyle's and Bray's TODAY (SHARED_TYPES). */
  QUO_REPLIES: AREAS.OPERATIONS,
  QUO_UNDELIVERED: AREAS.OPERATIONS,

  /* A PHONE THAT WILL NOT WORK TOMORROW IS LYLE'S, AND THIS IS DELIBERATE.
     It looks technical, and 5.0H.72's brief puts phone-readiness
     infrastructure under maintenance. But read the action it actually asks
     for: "ask Conrad to open HSF once while he has signal." That is a text
     message to a teenage driver about tomorrow's delivery, and the person who
     has that relationship is Lyle. Bray owns the machinery that DETECTS it;
     the conversation it produces is operations. */
  DRIVER_PHONE_NOT_READY: AREAS.OPERATIONS,

  /* THE PART OF IT THAT IS NOT A TEXT MESSAGE (5.0H.78). A phone that cannot
     save anything, that is holding work the server refused, or that is running
     a half-finished update is not a driver forgetting to open an app. Nothing
     Lyle can say to Conrad fixes it, and a card he can only forward is a card
     that teaches him to stop reading his own screen. See BRAY_REASONS in
     _lib/phone-readiness.mjs for exactly which complaints land here. */
  DRIVER_PHONE_BROKEN: AREAS.SYSTEM_MAINTENANCE,

  /* A DRIVER WHOSE PHONE WILL NOT SHARE ITS LOCATION PROPERLY IS LYLE'S (release-c location, owner
     2026-10-16: "very important for the operator to see and check with the guys"). Not on Always, location
     off, Precise off, or sharing turned off mid-route: the fix is a call to the driver about a setting, which
     is operations. Bray hears about it too, by push (notify-rules.mjs DRIVER_LOCATION_OFF, to BOTH); the
     card is Lyle's to act on. */
  DRIVER_LOCATION_NOT_ALWAYS: AREAS.OPERATIONS,

  /* A DRIVER WHO HAS NOT CONFIRMED HIS WHEELBARROW AND STRAP (release-c gear, owner 2026-10-17): a text to the
     driver the evening before, so operations; on Lyle's AND Bray's TODAY (SHARED_TYPES), whoever texts first. */
  DRIVER_GEAR_NOT_CONFIRMED: AREAS.OPERATIONS,

  /* A RE-APPROVAL CHANGED A DRIVER'S STOPS AND HIS PHONE DOES NOT HAVE IT (route-change-notice-1, owner 2026-11-01):
     a text to the driver, so operations; on Lyle's AND Bray's TODAY (SHARED_TYPES), whoever texts first. */
  DRIVER_ROUTE_CHANGED_TEXT: AREAS.OPERATIONS,

  /* ---- problems a driver reported from the road: Lyle ----
     These are `exceptions` rows, prefixed PROBLEM_. Access, a cancellation, a
     reload, an order that changed after the route was approved: every one of
     them is a decision about a delivery that is happening. */
  PROBLEM_ACCESS: AREAS.OPERATIONS,
  PROBLEM_CANCELLATION: AREAS.OPERATIONS,
  PROBLEM_RELOAD: AREAS.OPERATIONS,
  PROBLEM_ORDER_CHANGED_AFTER_APPROVAL: AREAS.OPERATIONS,
  PROBLEM_ORDER_CHANGE_AFFECTS_PLAN: AREAS.OPERATIONS,
  /* LD-3: a custom count far from its estimate is a review of what a customer was charged
     for a delivery Lyle ran — his decision, not a reconciliation. */
  PROBLEM_CUSTOM_COUNT_DEVIATION: AREAS.OPERATIONS,
  /* The obligation behind the confirmation text (rendered as CUSTOMER_MESSAGE_ACK on TODAY, and the NEW_ORDER feed event that
     follows it): Lyle's, like the card (owner 2026-10-12). */
  OBLIGATION_ACKNOWLEDGE: AREAS.OPERATIONS,
  OBLIGATION_DAY_BEFORE: AREAS.OPERATIONS,
  OBLIGATION_LONG_DISTANCE_PRICE_REQUIRED: AREAS.OPERATIONS,
  OBLIGATION_SOURCE_ITEM_CONFLICT: AREAS.OPERATIONS,
  /* A CHANGED-TIME / DAY-BEFORE UPDATE TEXT IS LYLE'S (lyle-texts-1, owner 2026-11-02; Bray's from 2026-10-11), with
     the replan that caused it. */
  CUSTOMER_MESSAGE_UPDATE: AREAS.OPERATIONS,

  /* ---- the money: Bray ---- */
  /* THESE THREE WERE READING AS OPERATIONS. `PROBLEM_UNPAID`,
     `PROBLEM_PAYMENT_MISMATCH` and `PROBLEM_PAYMENT_UNVERIFIED` are driver-
     reported exceptions, so they arrive through the same door as an access
     problem — and they are money that has not been counted, which is exactly
     the work the owner moved off Lyle's plate. */
  PROBLEM_UNPAID: AREAS.FINANCIAL_BACK_OFFICE,
  PROBLEM_PAYMENT_MISMATCH: AREAS.FINANCIAL_BACK_OFFICE,
  PROBLEM_PAYMENT_UNVERIFIED: AREAS.FINANCIAL_BACK_OFFICE,
  /* price-photo-1: an agreed (owner-set) price met a count that differs from what it was agreed for. A money decision
     about a delivery that happened: Bray's books, like a payment mismatch. */
  PROBLEM_AGREED_PRICE_EXTRA: AREAS.FINANCIAL_BACK_OFFICE,
  PROBLEM_AGREED_PRICE_SHORT: AREAS.FINANCIAL_BACK_OFFICE,
  MONEY_MISMATCH: AREAS.FINANCIAL_BACK_OFFICE,
  MONEY_UNPAID: AREAS.FINANCIAL_BACK_OFFICE,
  /* pay-later-1: a customer paying later, the driver texted the pay link. Money not in yet: Bray's to count, on Lyle's
     TODAY too (SHARED_TYPES) because the follow-up is his text. */
  MONEY_AWAITING: AREAS.FINANCIAL_BACK_OFFICE,
  OBLIGATION_VERIFY_PAYMENT: AREAS.FINANCIAL_BACK_OFFICE,
  OBLIGATION_FOLLOW_UP_UNPAID: AREAS.FINANCIAL_BACK_OFFICE,
  EMPLOYEE_OWED: AREAS.FINANCIAL_BACK_OFFICE,
  PAY_HOURS_NEEDED: AREAS.FINANCIAL_BACK_OFFICE,
  /* books-rhythm-1: the one "Books to close" card that stands for the open days' back-office cards. */
  BOOKS_TO_CLOSE: AREAS.FINANCIAL_BACK_OFFICE,
  /* timekeeping-1: a day finished with no return to the barn (pay is a floor until somebody says), and unpaid days
     whose amount depends on when pay starts. Both are pay questions. */
  RETURN_TIME_REQUIRED: AREAS.FINANCIAL_BACK_OFFICE,
  PAY_START_NOT_CHOSEN: AREAS.FINANCIAL_BACK_OFFICE,
  /* driver-day-guard-1: a phone that sent a tap or a time for a day that was over. The fact is kept;
     what it means for that day's hours is the back office's question. */
  PROBLEM_DRIVER_EVENT_QUARANTINED: AREAS.FINANCIAL_BACK_OFFICE,
  PROBLEM_DAY_CLOSE_TIME_REFUSED: AREAS.FINANCIAL_BACK_OFFICE,
  TIP_LOOKS_WRONG: AREAS.FINANCIAL_BACK_OFFICE,
  /* data-repair-1: a corrected tip left a balance between HSF and a driver. */
  TIP_BALANCE_OPEN: AREAS.FINANCIAL_BACK_OFFICE,
  CASH_WITH_DRIVER: AREAS.FINANCIAL_BACK_OFFICE,
  /* "SILAS IS BACK: CASH HE HANDED YOU?" (day close-out, owner 2026-10-12): the one card Lyle gets from the money side. He is the
     one who took the cash; Bray can enter the same number on the close-out. */
  CASH_HANDOVER: AREAS.OPERATIONS,
  EXPENSE_NEEDS_DETAIL: AREAS.FINANCIAL_BACK_OFFICE,
  MANUAL_RECORD_INCOMPLETE: AREAS.FINANCIAL_BACK_OFFICE,
  POSSIBLE_DUPLICATE_WORK: AREAS.FINANCIAL_BACK_OFFICE,

  /* ---- the machinery: Bray ---- */
  OBLIGATION_SOURCE_STALLED: AREAS.SYSTEM_MAINTENANCE,
  DRIVER_HAS_TWO_PHONES: AREAS.SYSTEM_MAINTENANCE,
  NOTIFIER_SILENT: AREAS.SYSTEM_MAINTENANCE,
  BACKUP_OVERDUE: AREAS.SYSTEM_MAINTENANCE,

  /* A PERSON STANDING STILL BELONGS TO WHOEVER SEES IT. Approving a new
     Operator phone takes one tap and blocks somebody from working until it
     happens. Assigning it to one owner would mean the other watching a person
     wait. */
  OPERATOR_PHONE_NEEDS_APPROVAL: AREAS.OPERATIONS,
  /* security-1: a driver phone waiting to be let in. Filed under OPERATIONS and shared (SHARED_TYPES): either may approve. */
  DRIVER_PHONE_NEEDS_APPROVAL: AREAS.OPERATIONS
};

/* THE DAY CARD'S STAGES READ THEIR OWNER FROM THIS MAP (operator-release-b-1). day-cycle.mjs used to keep its own copy
   (STAGE_OWNER), which still said Lyle for four stages whose cards had become Bray's. A stage now names the card type
   that does its work, and its owner is that type's owner here: one map, so the two cannot disagree again. The stage
   after the customer texts (the driver group text and Lyle's text) has no card of its own; it is the drivers-and-texts
   job, so it takes the owner of the outreach card. */
export const STAGE_CARD_TYPE = Object.freeze({
  ORDERS: 'OBLIGATION_LONG_DISTANCE_PRICE_REQUIRED',        // the price / the fee / an order to decide: Lyle
  DRIVERS_NEEDED: 'OBLIGATION_DAY_STAFFING',
  DRIVERS_CONTACTED: 'OBLIGATION_DRIVER_OUTREACH',
  DRIVERS_CONFIRMED: 'OBLIGATION_DRIVER_COMMITMENT_CHANGED',
  ROUTES_READY: 'OBLIGATION_APPROVE_ROUTE',
  CUSTOMER_TEXTS_SENT: 'CUSTOMER_MESSAGE_DAY_BEFORE',
  DRIVER_LYLE_PACKET: 'OBLIGATION_DRIVER_OUTREACH',
  DRIVER_PHONES_READY: 'DRIVER_PHONE_NOT_READY',
  READY_FOR_TOMORROW: 'OBLIGATION_APPROVE_ROUTE',
  ROUTES_COMPLETE: 'DRIVER_CLOSEOUT_OPEN',
  MONEY_BACK: 'MONEY_MISMATCH',
  DRIVERS_PAID: 'EMPLOYEE_OWED',
  DAY_CLOSED: 'OBLIGATION_DAY_REVIEW'
});

/* The owner identity (OPERATOR | BRAY) of a day-card stage, from the map above and AREA_BY_TYPE. */
export function stageOwner(stage) {
  const type = STAGE_CARD_TYPE[String(stage || '')];
  return type ? ownerOf({ type }).owner : OWNERS.LYLE;
}

export function areaOf(type) {
  return AREA_BY_TYPE[String(type || '')] || AREAS.OPERATIONS;
}

/* Whether anybody actually decided about this type, as opposed to it landing on
   Lyle by default. A test walks the endpoint's whole vocabulary against this so
   that a card type added in a later pass cannot silently become Lyle's. */
export function isMapped(type) {
  return Object.prototype.hasOwnProperty.call(AREA_BY_TYPE, String(type || ''));
}

export const MAPPED_TYPES = Object.freeze(Object.keys(AREA_BY_TYPE));

/* WHEN BACK-OFFICE WORK BECOMES OPERATIONAL.
 *
 * Only two things promote a card off Bray's list and onto Lyle's, and both are
 * about a customer being affected today rather than about the size of a
 * number:
 *
 *   · the card is CRITICAL and names a customer promise that is live now;
 *   · the machinery is broken in a way that stops the day HSF is running.
 *
 * Money that is merely unreconciled never escalates, however old. Conrad's
 * $590 has been unverified since 5 September and it has not stopped a single
 * delivery — putting it on Lyle's screen every morning would teach him that
 * his screen is full of things he cannot act on. */
function escalates(need) {
  if (!need) return false;
  const type = String(need.type || '');
  if (type === 'OBLIGATION_SOURCE_STALLED' && need.blocks_today === true) return true;
  if (need.severity === 'CRITICAL' && need.blocks_delivery === true) return true;
  return false;
}

/* The owner of one piece of work, and why. Returns the area, the identity that
   owns it, and whether an escalation moved it. */
export function ownerOf(need) {
  const area = areaOf(need && need.type);
  const base = AREA_OWNER[area] || OWNERS.LYLE;
  if (base !== OWNERS.LYLE && escalates(need)) {
    return { area, owner: OWNERS.LYLE, escalated: true, owned_by_default: base };
  }
  return { area, owner: base, escalated: false, owned_by_default: base };
}

/* Stamp a list of needs with ownership. Called once, where the list is built,
   so that every consumer — the screen, the badge, the overflow count — reads
   the same answer. */
export function assignOwnership(needs) {
  return (needs || []).map((n) => {
    const o = ownerOf(n);
    return { ...n, area: o.area, owner: o.owner, owner_escalated: o.escalated,
      ...(SHARED_TYPES.has(n && n.type) ? { shared_owners: [OWNERS.LYLE, OWNERS.BRAY] } : {}) };
  });
}

/* WHAT THIS IDENTITY IS PERSONALLY ON THE HOOK FOR.
 *
 * ADMIN sees everything: it is the break-glass identity and hiding work from it
 * would be the one case where this map could cost somebody a Saturday.
 *
 * An unknown identity also sees everything, for the same reason — a filter that
 * fails closed on work is a filter that loses work. */
/* SHARED CARDS (ops-lane-1, owner 2026-10-05): on BOTH owners' TODAY. Reorder texts are Lyle's
   and Bray's alike; whoever acts first wins, and the queue behind the card is one server table. */
/* Referrals (owner, 10/8): a referred customer whose referrer is not driving is on both Lyle's and Bray's TODAY. */
/* A customer who has an issue (day-after-1): Bray raises it from the day-after sheet and Lyle plans the make-good,
   so the case is on both of their TODAYs and ranks above the routine texts on each. */
/* A driver who has not confirmed his wheelbarrow and strap (release-c gear): "a TODAY card for both". */
/* A driver whose route changed and whose phone does not have it (route-change-notice-1): both, whoever texts first. */
/* A customer who has not paid (lyle-texts-1, owner 2026-11-02): the reminder is a customer text, so Lyle's; the money
   is still Bray's to count. On both, whoever texts first. */
export const SHARED_TYPES = new Set(['REORDERS_DUE', 'OBLIGATION_REFERRER_NOT_DRIVING', 'SERVICE_RECOVERY_DUE',
  'DRIVER_GEAR_NOT_CONFIRMED', 'QUO_REPLIES', 'QUO_UNDELIVERED', 'DRIVER_ROUTE_CHANGED_TEXT',
  'OBLIGATION_FOLLOW_UP_UNPAID', 'MONEY_AWAITING', 'DRIVER_STALLED', 'CUSTOMER_RUNNING_LATE',
  /* security-1 (owner 2026-11-29): a driver phone waiting for approval; whoever sees it first approves or denies. */
  'DRIVER_PHONE_NEEDS_APPROVAL']);

export function isMine(need, identity) {
  if (!identity || identity === 'ADMIN') return true;
  if (need && SHARED_TYPES.has(need.type) && (identity === OWNERS.LYLE || identity === OWNERS.BRAY)) return true;
  return ownerOf(need).owner === identity;
}

export function mine(needs, identity) {
  return assignOwnership(needs).filter((n) => isMine(n, identity));
}
