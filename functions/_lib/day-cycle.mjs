/* ONE DAY CARD: ONE STAGE, ONE CONCERN, ONE ACTION (OS1-C, 2026-09-27).
 *
 * Lyle runs a delivery day through twelve stages, and until now each of them was its own card
 * somewhere on TODAY: staffing, outreach, day-before texts, phones, route approval, closeout,
 * money, pay, day review. Every one was individually true and together they were a dashboard.
 * This file answers the only question Lyle has: WHERE IS THIS DAY, AND WHAT DO I DO NEXT?
 *
 *   ORDERS -> DRIVERS NEEDED -> DRIVERS CONTACTED -> DRIVERS CONFIRMED -> ROUTES READY ->
 *   CUSTOMER TEXTS SENT -> DRIVER PHONES READY -> READY FOR TOMORROW -> ROUTES COMPLETE ->
 *   MONEY BACK -> DRIVERS PAID -> DAY CLOSED
 *
 * IT COMPUTES NOTHING NEW. Every fact is an existing computation's answer: the stored staffing
 * answer and outreach statuses (never a solve), the messages owed, FR1's phone readiness, the
 * routes, the unfinished-stop classifier, the day's money closeout (day-money.mjs) and the
 * DAY_REVIEW settlement. No table is added.
 *
 * THE RULES IT KEEPS
 *   - Unknown is never done. A missing or unreadable fact makes its step UNKNOWN, and the stage
 *     stops there. Staffing that is being worked out again reads UPDATING, never ENOUGH.
 *   - The first step that is not done is the stage. A later fact never marks an earlier step done.
 *   - A step that cannot happen yet (texts before the day before, the run before the day) is LATER.
 *     It is not done; the card says when it happens and offers no button.
 *   - A confirmed day is terminal. DAY CLOSED is returned whatever else is open; late money raises
 *     its own existing card and never reopens the day.
 *   - The owner split is kept: when the stage belongs to the other person, the viewer's card says
 *     "Waiting on Bray" (or Lyle) and carries no button. The same function serves both.
 *
 * `dayCycle(facts)` and `pickFocus()` are pure. `loadDayFacts()` reads, all at once, and accepts
 * reads TODAY already holds so the day card costs the screen as few round trips as possible.
 */
import { outreachView } from './outreach.mjs';
import { storedStaffing } from './staffing-refresh.mjs';
import { keepOrReleaseWords } from './staffing-decision.mjs';
import { unpricedOrders } from './order-readiness.mjs';
import { phoneReadinessForDay } from './phone-readiness.mjs';
import { unfinishedStops, needsAPerson } from './unfinished-stops.mjs';
import { dayCloseFacts, dayWords } from './day-money.mjs';
import { daySettlement } from './day-review.mjs';
import { addDays } from './business-date.mjs';
import { committedPlan } from './committed-plan.mjs';
import { weekday } from './day-packet.mjs';
import { trucksByDriver, planningCapacityOf, allTrucksByDriver, describeTruck } from './trucks.mjs';
import { toldClockFromPlan } from './told-barn-time.mjs';
import { loadDayPacket } from './day-packet-store.mjs';
import { properFirstName } from './customer-name.mjs';
import { stageOwner, ownerOf, OWNERS } from './task-ownership.mjs';
const stageOwnerOfType = (type) => ownerOf({ type }).owner;

export const STAGES = [
  'ORDERS', 'DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'ROUTES_READY',
  'CUSTOMER_TEXTS_SENT', 'DRIVER_LYLE_PACKET', 'DRIVER_PHONES_READY', 'READY_FOR_TOMORROW', 'ROUTES_COMPLETE',
  'MONEY_BACK', 'DRIVERS_PAID', 'DAY_CLOSED'
];

export const STAGE_WORDS = {
  ORDERS: 'ORDERS', DRIVERS_NEEDED: 'DRIVERS', DRIVERS_CONTACTED: 'DRIVERS', DRIVERS_CONFIRMED: 'DRIVERS',
  ROUTES_READY: 'ROUTES', CUSTOMER_TEXTS_SENT: 'CUSTOMER TEXTS', DRIVER_LYLE_PACKET: 'DRIVER & LYLE TEXTS',
  DRIVER_PHONES_READY: 'DRIVER PHONES',
  READY_FOR_TOMORROW: 'READY', ROUTES_COMPLETE: 'ON THE ROAD', MONEY_BACK: 'MONEY',
  DRIVERS_PAID: 'DRIVER PAY', DAY_CLOSED: 'CLOSE THE DAY'
};

/* WHOSE STEP IS IT. ONE MAP (operator-release-b-1): task-ownership.mjs decides, by the card type that does the
   stage's work (STAGE_CARD_TYPE there), and this file reads it. It used to keep its own copy, which went on saying
   Lyle for the driver stages and the customer texts after those cards became Bray's. The identities are the ones
   TODAY splits by: OPERATOR is Lyle, BRAY is Bray. */
export const LYLE = OWNERS.LYLE, BRAY = OWNERS.BRAY;
export const STAGE_OWNER = Object.freeze(Object.fromEntries(STAGES.map((s) => [s, stageOwner(s)])));
const PERSON = { [LYLE]: 'Lyle', [BRAY]: 'Bray' };
/* Acts that keep their button for either person (said, never a lock): the long-distance fee texts and the
   driver / Lyle texts, which either owner may need to send when the other is unreachable. */
/* PICK THE TRUCK is either person's to answer (operator-walkthrough-fixes-1): Bray picked Jake's truck on the walkthrough. */
const NO_LOCK_ACTS = new Set(['distance-open', 'fee-text-open', 'day-packet', 'day-truck-open']);

const DONE_LIKE = new Set(['DONE', 'NOT_NEEDED']);
const money = (c) => '$' + (Number(c || 0) / 100).toFixed(2);
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const firstOf = (name) => String(name || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0] || 'the driver';
const up = (s) => String(s || '').toUpperCase();
/* "SEP 5": the day a historical card is about, said the way a person says a date weeks later. */
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const monthDay = (date) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  return m ? MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) : String(date || '');
};
const short = (date) => {
  const w = dayWords(date);            // "Saturday 9/26"
  return w.slice(0, 3).toUpperCase() + w.slice(w.indexOf(' '));
};

/* ------------------------------------------------------------------ THE STEPS */

/* THE LONG-DISTANCE FEE, AS A DAY'S STATE (owner-review-train-3). One row per far order on the date, from
   the same records the fee flow writes (order_distance_quotes + delivery_fee_quotes):
     TEXT           the fee text has not been sent                                  FEE TEXT TO SEND   (blocks)
     WAITING        sent, the customer has not answered                              WAITING FOR ANSWER (blocks)
     ADDRESS        the address could not be measured                                (blocks)
     ACCEPTED       the customer said yes, the fee is on the order                   resolved
     DECLINED_FEE   said no to the fee        DECLINED_TOTAL   said no to the total
     DECLINED_OTHER said no for another reason  NO_RESPONSE   the owner recorded that nobody answered
   A declined or unanswered order is not "waiting on a text": it needs ONE decision (cancel it or take it
   off the day), so it is an order to decide, never a fee text to send. */
export const FEE_BLOCKING = new Set(['TEXT', 'WAITING', 'ADDRESS']);
export const FEE_DECIDE = new Set(['DECLINED_FEE', 'DECLINED_TOTAL', 'DECLINED_OTHER', 'NO_RESPONSE']);
const feeWho = (r) => up(r.first_name || 'THEM');
const feeDollars = (c) => (c === null || c === undefined ? '' : ' · $' + (Number(c) % 100 === 0 ? Number(c) / 100 : (Number(c) / 100).toFixed(2)));
const FEE_DECIDE_WORDS = {
  DECLINED_FEE: (r) => feeWho(r) + ' SAID NO TO THE FEE',
  DECLINED_TOTAL: (r) => feeWho(r) + ' SAID NO TO THE TOTAL',
  DECLINED_OTHER: (r) => feeWho(r) + ' SAID NO',
  NO_RESPONSE: (r) => 'NO ANSWER FROM ' + feeWho(r)
};

/* The order-level gates, separately: ORDERS_VALID (nothing unpriced, no declined fee still on the day, no
   thank-you owed) and FEES_RESOLVED (no fee text to send, none waiting). */
export function orderGates(f) {
  const o = f.orders;
  if (!o) return null;
  const rows = Array.isArray(o.fee_rows) ? o.fee_rows : null;
  const acks = o.acks_owed || [], unpriced = o.unpriced || [];
  /* A FEE TEXT FOLDED INTO THE CONFIRMATION (operator-release-b-3, owner 2026-10-12): while a far order's confirmation is
     unsent, the confirmation IS the fee text, so the order is one thing to do, not two. Such a row stays an open fee
     (the customer has not been told yet, and the fee gate still holds) but its action is the confirmation, and the
     confirmation is not counted a second time. */
  const foldedIds = new Set(acks.filter((a) => a.ack_fee_kind === 'FEE').map((a) => a.order_id));
  const feeOpen = (rows ? rows.filter((r) => FEE_BLOCKING.has(r.phase)) : (o.fee_open || []).map((x) => ({ ...x, phase: 'TEXT' })))
    .map((r) => (r.phase === 'TEXT' && foldedIds.has(r.order_id) ? { ...r, folded: true } : r));
  const decide = rows ? rows.filter((r) => FEE_DECIDE.has(r.phase)) : [];
  const accepted = rows ? rows.filter((r) => r.phase === 'ACCEPTED') : [];
  /* A REFERRED CUSTOMER WHOSE REFERRER IS NOT DRIVING THE DAY (owner, 10/8; the REFERRER_NOT_DRIVING obligation)
     is a BLOCKER: APPROVE & SEND for the day waits until he is driving or the owner records "deliver without
     him this time". Read from the open obligation; not readable = none (the approval preflight still refuses). */
  const referrals = Array.isArray(o.referrals_open) ? o.referrals_open : [];
  return { rows, feeOpen, decide, accepted, acks, acks_alone: acks.filter((a) => !foldedIds.has(a.order_id)), unpriced, referrals,
    fees_resolved: feeOpen.length === 0,
    orders_valid: unpriced.length === 0 && decide.length === 0 && acks.length === 0 && referrals.length === 0 };
}

function stepOrders(f) {
  const g = orderGates(f);
  if (!g) return { state: 'UNKNOWN', concern: { code: 'ORDERS_UNKNOWN', count: null, says: 'HSF could not read this day’s orders.' } };
  const { feeOpen, decide, acks, unpriced, referrals } = g;
  const n = feeOpen.length + decide.length + g.acks_alone.length + unpriced.length + referrals.length;
  if (!n) return { state: 'DONE' };
  /* THE FEE FLOW FIRST: a far customer is told the fee before anything else about their order. */
  if (g.rows && feeOpen.length) {
    const texts = feeOpen.filter((r) => r.phase === 'TEXT'), waiting = feeOpen.filter((r) => r.phase === 'WAITING');
    const address = feeOpen.filter((r) => r.phase === 'ADDRESS');
    if (texts.length && texts[0].folded) {
      const r = texts[0];
      return { state: 'NOW', concern: { code: 'FEE_IN_CONFIRMATION', count: texts.length,
        head: texts.length === 1 ? 'TEXT ' + feeWho(r) + ' THE CONFIRMATION, WITH THE FEE' + feeDollars(r.fee_cents)
          : texts.length + ' CONFIRMATIONS TO SEND, WITH A FEE',
        says: (texts.length === 1 ? r.first_name + ' is ' + Math.round(r.road_minutes || 0) + ' minutes away' : 'These customers are past the free delivery distance') +
          '. The confirmation text tells them the fee. Delivery is not confirmed until they answer it.' +
          (waiting.length ? ' ' + waiting.length + ' more waiting for an answer.' : '') },
        action: { label: 'TEXT ' + feeWho(r), act: 'msg-open', id: r.order_id, mtype: 'ACK_SENT' },
        owner: stageOwnerOfType('CUSTOMER_MESSAGE_ACK') };
    }
    if (texts.length) {
      const r = texts[0];
      return { state: 'NOW', concern: { code: 'FEE_TEXT_TO_SEND', count: texts.length,
        head: texts.length === 1 ? 'TEXT ' + feeWho(r) + ' THE FEE' + feeDollars(r.fee_cents) : texts.length + ' FEE TEXTS TO SEND',
        says: (texts.length === 1 ? r.first_name + ' is ' + Math.round(r.road_minutes || 0) + ' minutes away' : 'These customers are past the free delivery distance') +
          '. Delivery is not confirmed until they answer the fee.' + (waiting.length ? ' ' + waiting.length + ' more waiting for an answer.' : '') },
        action: { label: 'TEXT ' + feeWho(r), act: 'fee-text-open', id: r.order_id } };
    }
    if (waiting.length) {
      const r = waiting[0];
      return { state: 'NOW', concern: { code: 'FEE_WAITING_FOR_ANSWER', count: waiting.length,
        head: waiting.length === 1 ? 'WAITING ON ' + feeWho(r) + feeDollars(r.fee_cents) + ' FEE' : waiting.length + ' CUSTOMERS WAITING ON A FEE ANSWER',
        says: 'The fee text went out. Record what ' + (waiting.length === 1 ? r.first_name : 'each customer') + ' answers.' },
        action: { label: 'WHAT DID ' + feeWho(r) + ' SAY', act: 'fee-text-open', id: r.order_id } };
    }
    const r = address[0];
    return { state: 'NOW', concern: { code: 'FEE_ADDRESS', count: address.length,
      head: 'CHECK ' + feeWho(r) + '’S ADDRESS', says: 'HSF could not measure the drive, so it cannot work out a fee.' },
      action: { label: 'OPEN ORDERS', act: 'fee-orders' } };
  }
  /* A customer who said no to the fee, or never answered, is still on the day: one decision. */
  if (decide.length) {
    const r = decide[0];
    return { state: 'NOW', concern: { code: 'FEE_DECISION', count: decide.length,
      head: decide.length === 1 ? FEE_DECIDE_WORDS[r.phase](r) : decide.length + ' LONG-DISTANCE ORDERS TO DECIDE',
      says: 'The delivery cannot be sent while the fee is open. Cancel the order or take it off this day.' },
      action: { label: 'OPEN THE ORDER', act: 'order-edit', id: r.order_id } };
  }
  /* A REFERRAL THE REFERRER IS NOT DRIVING (owner, 10/8): one decision, ask him or deliver without him. */
  if (referrals.length && !acks.length && !unpriced.length) {
    const r = referrals[0];
    const who = r.driver_first || 'the referrer';
    return { state: 'NOW', concern: { code: 'REFERRER_NOT_DRIVING', count: referrals.length, order_id: r.order_id,
      head: referrals.length === 1 ? (r.customer_name || 'A CUSTOMER').toUpperCase() + ' IS ' + who.toUpperCase() + '\u2019S REFERRAL, ' + who.toUpperCase() + ' IS NOT DRIVING'
        : referrals.length + ' REFERRALS WHOSE DRIVER IS NOT DRIVING',
      says: 'Referrals go to the driver who referred them. Ask ' + who + ' to drive, or choose to deliver without ' + who + ' this time. The day cannot be sent until then.' },
      action: { label: 'OPEN DRIVERS FOR THAT DAY', act: 'outreach-open' } };
  }
  const fees = feeOpen;
  const concern = { code: 'ORDERS_TO_ANSWER', count: n,
    head: n === 1 ? '1 ORDER TO ANSWER' : n + ' ORDERS TO ANSWER',
    says: fees.length ? 'A delivery needs its long-distance price before the customer is told anything.'
      : (acks.length ? 'Each new order gets a thank-you text with the day.'
        : (unpriced.every((u) => u.reason === 'CUSTOM_NEEDS_PIECES')
          ? 'PLANNING QUANTITY NEEDED: a fill-my-space order needs an estimated piece count to plan the load.'
          : 'A delivery has no price or piece count yet.')) };
  const action = fees.length ? { label: 'PRICE IT', act: 'distance-open', id: fees[0].order_id }
    : (acks.length ? { label: 'REVIEW', act: 'msg-open', id: acks[0].order_id, mtype: acks[0].type }
      : { label: 'OPEN THE ORDER', act: 'order-edit', id: unpriced[0].order_id });
  /* THE THANK-YOU TEXT FOR A NEW ORDER IS BRAY'S (customer texting, task-ownership.mjs); a price or an order to open is Lyle's. */
  return { state: 'NOW', concern, action, ...(action.act === 'msg-open' ? { owner: stageOwnerOfType('CUSTOMER_MESSAGE_ACK') } : {}) };
}

/* THE ONE ADAPTER FOR "ARE THERE ENOUGH DRIVERS" (owner-review-train-3). SATURDAY READY needs enough drivers
   who CAN DRIVE. The availability contract (branch availability-truth-1) will define CAN_DRIVE; until it
   lands this consumes the existing staffing decision state (stepsDrivers, below). When it lands, replace the
   body of this ONE function: the readiness summary and the day card call nothing else for driver coverage.
   Returns the three driver steps [needed, contacted, confirmed], each { state, concern?, action? }. */
export function driverCoverage(f) { return stepsDrivers(f); }

/* The three driver steps read the stored staffing answer and the outreach statuses. Once the
   day's routes are approved the routes are the authority, so all three are done. */
function stepsDrivers(f) {
  const r = f.routes || {};
  if (Number(r.n) > 0 && Number(r.approved) >= Number(r.n)) return [{ state: 'DONE' }, { state: 'DONE' }, { state: 'DONE' }];
  const s = f.staffing;
  if (!s || !s.known) {
    const u = { state: 'UNKNOWN', concern: { code: 'STAFFING_UNKNOWN', count: null, head: 'STAFFING NOT WORKED OUT YET',
      says: 'HSF has not worked out who this day needs yet. It does that by itself in a moment.' } };
    return [u, { state: 'UNKNOWN' }, { state: 'UNKNOWN' }];
  }
  if (!s.fresh) {
    const u = { state: 'UNKNOWN', concern: { code: 'STAFFING_UPDATING', count: null, head: 'STAFFING UPDATING',
      says: 'Something changed since this was worked out. The new answer arrives by itself.' } };
    return [u, { state: 'UNKNOWN' }, { state: 'UNKNOWN' }];
  }
  if (s.state === 'NO_DELIVERIES') return [{ state: 'NOT_NEEDED' }, { state: 'NOT_NEEDED' }, { state: 'NOT_NEEDED' }];
  /* A STORED ANSWER THIS CARD DOES NOT UNDERSTAND IS NOT "ENOUGH". The staffing lane owns the
     stored row and may add states and fields; anything unrecognised reads as unknown. */
  if (!['ENOUGH', 'SUGGESTED', 'REQUIRED'].includes(s.state)) {
    return [{ state: 'UNKNOWN', concern: { code: 'STAFFING_UNKNOWN', count: null, head: 'STAFFING NEEDS A LOOK',
      says: 'The staffing answer for this day is not one this card can read. Open drivers to see it.' },
      action: { label: 'OPEN DRIVERS', act: 'outreach-open' } }, { state: 'UNKNOWN' }, { state: 'UNKNOWN' }];
  }
  /* NEVER "ENOUGH" WITH A DELIVERY LEFT OVER. An answer that says enough while its own plan leaves
     a stop uncovered, or breaks a promise, is not enough.
     COVERAGE IS THE STORED ANSWER'S (OS1 review S1). When the crew's own base solve missed and a
     searched plan with nobody added keeps every promise (base_search_miss), the answer is ENOUGH and
     `base` is the infeasible solve that was superseded: reading it here called a covered day
     "N DELIVERIES NOT COVERED" while Drivers said ready. The deliveries left over are the answer's
     `uncovered` list; `base` is only the fallback for a row stored before that list existed. */
  const leftOver = Array.isArray(s.uncovered) ? s.uncovered.length
    : (s.base ? Number(s.base.deliveries_left_over) || 0 : 0);
  const uncovered = s.state !== 'REQUIRED' && !s.base_search_miss &&
    (leftOver > 0 || !!(s.base && s.base.keeps_every_promise === false));
  if (uncovered) {
    const left = leftOver;
    return [{ state: 'NOW', concern: { code: 'STAFFING_UNCOVERED', count: left || null,
      head: left ? plural(left, 'DELIVERY', 'DELIVERIES') + ' NOT COVERED' : 'STAFFING DOES NOT COVER THE DAY',
      says: 'The drivers confirmed so far cannot deliver every order and keep every promise.' },
      action: { label: 'OPEN DRIVERS', act: 'outreach-open' } }, { state: 'LATER' }, { state: 'LATER' }];
  }
  /* KEEP OR RELEASE IS A DECISION ON THE CARD, NOT A DONE STEP (OS1 review S2, owner rule 2026-09-27).
     Either the day is staffed but keeping a confirmed driver costs materially more than a swap
     (ENOUGH + decision_needed), or only a swap keeps every promise (REQUIRED, mode KEEP_OR_RELEASE).
     Both are Lyle's call. The first marked all three driver steps DONE and left the question on a
     FOLDABLE card; the second said "NEED 1 DRIVER / ASK <the swap-in>", which is not the question. */
  const dn = s.decision_needed && s.decision_needed.kind === 'KEEP_OR_RELEASE' ? s.decision_needed : null;
  if (dn || s.mode === 'KEEP_OR_RELEASE') {
    const keep = ((dn && dn.keep_names) || []).filter(Boolean).map(firstOf);
    return [{ state: 'NOW', concern: { code: 'KEEP_OR_RELEASE', count: null,
      head: 'KEEP OR RELEASE ' + (keep.length === 1 ? up(keep[0]) : 'A CONFIRMED DRIVER') + '?',
      says: keepOrReleaseWords(dn) || (s.words && s.words.detail) ||
        'Keeping a confirmed driver or asking a different one instead is your decision.' },
      action: { label: 'DECIDE', act: 'outreach-open' } }, { state: 'LATER' }, { state: 'LATER' }];
  }
  /* NEVER READY ON A TRUCK HSF CANNOT PLAN (DP1). The answer said enough, but it counted a confirmed
     driver on an estimated stand-in, and the real plan will not route him ("NO PLAN YET" after
     "staffing ready"). Said here, before anything is planned or sent, with the one fix. */
  const noTruck = (s.crew_truck_needed || []).filter((x) => x && x.driver_id);
  if ((s.state === 'ENOUGH' || s.state === 'SUGGESTED') && noTruck.length) {
    const who = firstOf(noTruck[0].name);
    return [{ state: 'NOW', concern: { code: 'DRIVER_TRUCK_NEEDED', count: noTruck.length,
      head: noTruck.length === 1 ? up(who) + ' HAS NO TRUCK TO PLAN WITH' : noTruck.length + ' DRIVERS HAVE NO TRUCK TO PLAN WITH',
      says: 'The plan needs ' + who + ', and HSF has no truck size it can plan with. Add the truck and what it carries, ' +
        'or ask a driver who has one. Nothing can be sent until then.' },
      action: { label: 'ADD ' + up(who) + '’S TRUCK', act: 'fix-truck', id: noTruck[0].driver_id } },
      { state: 'LATER' }, { state: 'LATER' }];
  }
  if (s.state === 'ENOUGH' || s.state === 'SUGGESTED') return [{ state: 'DONE' }, { state: 'DONE' }, { state: 'DONE' }];

  /* REQUIRED. Never "FIND 0": a required answer whose count is 0 means a different driver is
     needed, and says so by name. */
  const ask = s.to_ask || [];
  const notAsked = ask.filter((a) => a.ask_state === 'TO_ASK');
  const waiting = ask.filter((a) => a.ask_state === 'WAITING');
  const answeredNo = ask.filter((a) => a.ask_state === 'ANSWERED');
  const nMore = s.required_more;
  const needHead = nMore === null || nMore === undefined ? 'FIND MORE DRIVERS'
    : (nMore === 0 ? 'NEED A DIFFERENT DRIVER' : 'NEED ' + (nMore === 1 ? '1 DRIVER' : nMore + ' DRIVERS'));
  const needed = (notAsked.length || !ask.length)
    ? { state: 'NOW', concern: { code: 'DRIVERS_NEEDED', count: nMore || notAsked.length || null, head: needHead,
        says: notAsked.length
          ? (notAsked[0].work_words ? firstOf(notAsked[0].name) + ': ' + notAsked[0].work_words + '.' : 'The plan needs ' + firstOf(notAsked[0].name) + ' to deliver every order.') +
            /* Said before anyone is asked (DP1): a yes from him still needs his truck entered. */
            (notAsked[0].truck_estimated ? ' HSF has no truck it can plan ' + firstOf(notAsked[0].name) + ' with yet; a yes still needs his truck added.' : '')
          : 'Even every driver HSF could ask would not keep every promise. Find more drivers or move a delivery.' },
        action: { label: notAsked.length ? 'ASK ' + up(firstOf(notAsked[0].name)) : 'FIND DRIVERS', act: 'outreach-open' } }
    : { state: 'DONE' };
  const contacted = waiting.length
    ? { state: 'NOW', concern: { code: 'DRIVERS_WAITING', count: waiting.length,
        head: 'WAITING ON ' + up(firstOf(waiting[0].name)),
        says: 'Asked' + (waiting[0].asked_words ? ' ' + waiting[0].asked_words : '') + '. No answer yet.' },
        action: { label: 'RECORD ANSWER', act: 'outreach-open' } }
    : (needed.state === 'DONE' ? { state: 'DONE' } : { state: 'LATER' });
  const confirmed = answeredNo.length
    ? { state: 'NOW', concern: { code: 'DRIVER_ANSWERED', count: answeredNo.length,
        head: up(firstOf(answeredNo[0].name)) + (answeredNo[0].status === 'UNAVAILABLE' ? ' CAN’T DRIVE' : ' SAID MAYBE'),
        says: 'The day still needs ' + (nMore ? plural(nMore, 'more driver', 'more drivers') : 'another driver') + '.' },
        action: { label: 'ASK SOMEONE ELSE', act: 'outreach-open' } }
    : { state: contacted.state === 'DONE' ? 'NOW' : 'LATER',
        concern: { code: 'DRIVERS_NEEDED', count: nMore, head: needHead, says: 'Staffing still needs a driver.' },
        action: { label: 'OPEN DRIVERS', act: 'outreach-open' } };
  return [needed, contacted, confirmed];
}

function stepRoutes(f) {
  const r = f.routes;
  if (!r) return { state: 'UNKNOWN' };
  if (!Number(r.stops)) {
    return { state: 'NOW', concern: { code: 'PLAN_THE_DAY', count: null, head: 'PLAN THE DAY',
      says: 'Nothing is planned yet.' }, action: { label: 'PLAN THE DAY', act: 'go-routes' } };
  }
  const approved = Number(r.n) > 0 && Number(r.approved) >= Number(r.n);
  const unrouted = Number((f.orders && f.orders.unrouted) || 0);
  /* A SENT DAY WITH A BOOKED DELIVERY ON NO ROUTE IS NOT READY (the upcoming-day sentinel, folded
     in). Somebody is booked and nobody is set to take them. */
  if (approved && unrouted) {
    return { state: 'NOW', concern: { code: 'DELIVERIES_NOT_ROUTED', count: unrouted,
      head: plural(unrouted, 'DELIVERY', 'DELIVERIES') + ' ON NO ROUTE',
      says: (unrouted === 1 ? 'It is' : 'They are') + ' booked for this day and nobody is set to take ' +
        (unrouted === 1 ? 'it' : 'them') + '. Plan it in, move it, or cancel.' },
      action: { label: 'PLAN THE DAY', act: 'go-routes' } };
  }
  /* Sent routes are the authority: the preflight's re-plan never moves a sent day backwards, so
     the preflight answer can only ever agree with the cheap one or say more before sending. */
  /* A SENT DAY WHOSE DRIVER HAS NO TRUCK HSF CAN PLAN WITH IS NOT READY (TRUCKS KNOWN). */
  const noTruck = approved && !r.reapprove_open && f.trucks && Array.isArray(f.trucks.unknown) ? f.trucks.unknown : [];
  const choose = noTruck.filter((x) => x.needs_choice);
  if (choose.length) {
    const who = firstOf(choose[0].name);
    const opts = (choose[0].trucks || []).map((t) => t.described_as + ' (' + juniorsWords(t.capacity_juniors) + ')');
    return { state: 'NOW', concern: { code: 'TRUCK_CHOICE', count: choose.length,
      head: 'WHICH TRUCK IS ' + up(who) + ' BRINGING?',
      says: who + ' has ' + (opts.length === 2 ? 'two' : opts.length) + ' measured trucks' + (opts.length ? ': ' + opts.join(' and ') : '') +
        '. Pick the one he is bringing so the day is planned with it.' },
      action: { label: 'PICK THE TRUCK', act: 'day-truck-open', id: choose[0].driver_id } };
  }
  if (noTruck.length) {
    const who = firstOf(noTruck[0].name);
    return { state: 'NOW', concern: { code: 'TRUCK_UNKNOWN', count: noTruck.length,
      head: noTruck.length === 1 ? up(who) + ' HAS NO TRUCK SIZE' : noTruck.length + ' DRIVERS HAVE NO TRUCK SIZE',
      says: 'The sent day uses ' + who + ', and HSF has no truck size it can plan with. Add the truck and what it carries.' },
      action: { label: 'ADD ' + up(who) + '’S TRUCK', act: 'fix-truck', id: noTruck[0].driver_id } };
  }
  if (approved && !r.reapprove_open) return { state: 'DONE' };
  const blockers = !approved && f.preflight && Number(f.preflight.blockers) > 0 ? Number(f.preflight.blockers) : 0;
  if (approved && r.reapprove_open) {
    return { state: 'NOW', concern: { code: 'ROUTES_CHANGED', count: null, head: 'ROUTES CHANGED',
      says: 'Something changed after the routes were sent. Send them again.' },
      action: { label: 'REVIEW & SEND', act: 'go-routes' } };
  }
  if (blockers) {
    return { state: 'NOW', concern: { code: 'ROUTES_BLOCKED', count: blockers,
      head: plural(blockers, 'THING', 'THINGS') + ' TO FIX BEFORE SENDING',
      says: f.preflight.says || 'The plan has something to fix before it goes to the drivers.' },
      action: { label: 'REVIEW', act: 'go-routes' } };
  }
  return { state: 'NOW', concern: { code: 'ROUTES_READY_TO_SEND', count: Number(r.stops), head: 'ROUTES READY TO SEND',
    says: plural(Number(r.stops), 'delivery', 'deliveries') + ' planned. Nothing goes to a driver until you send it.' },
    action: { label: 'REVIEW & SEND', act: 'go-routes' } };
}

/* Day-before texts exist only for tomorrow (messages.mjs), so "none owed" three days out means
   "not yet", never "sent". On the day itself and after, a day-before text is no longer the job. */
function stepTexts(f, rel) {
  if (rel.past || rel.isToday || rel.departed) return { state: 'NOT_NEEDED' };
  if (!rel.isTomorrow) {
    return { state: 'LATER', concern: { code: 'TEXTS_LATER', count: null, head: 'CUSTOMER TEXTS LATER',
      says: 'Customer texts go out ' + dayWords(addDays(f.date, -1)).split(' ')[0] + ', the day before.' } };
  }
  const t = f.texts;
  if (!t || !t.known) return { state: 'UNKNOWN', concern: { code: 'TEXTS_UNKNOWN', count: null, head: 'CUSTOMER TEXTS',
    says: 'HSF could not read which texts are owed.' } };
  if (!t.owed) return { state: 'DONE' };
  return { state: 'NOW', concern: { code: 'TEXTS_READY', count: t.owed,
    head: 'CUSTOMER TEXTS ' + t.owed + ' READY',
    says: 'Each gives an honest window; a closer time comes in the morning.' },
    action: { label: 'REVIEW', act: 'texts-open' } };
}

/* THE DRIVER GROUP TEXT AND LYLE'S TEXT (owner-review-train-3). Drafted from the plan as sent; the day is
   not ready until a person has said they sent BOTH, and a text sent for an older plan does not count.
   `f.packet` is { state, kinds: { DRIVER_GROUP: state, LYLE: state } } from day-packet-store.mjs; undefined
   (a fixture that predates the packet) is not required; null (could not be read) is UNKNOWN, never done. */
function stepPacket(f, rel) {
  if (f.packet === undefined) return { state: 'NOT_NEEDED' };
  /* The texts are for the evening before. On the delivery day itself the drivers are leaving: a packet nobody
     sent is a phone call now, not a card (the day's sheet still opens the drafts). */
  if (rel.past || rel.isToday || rel.departed) return { state: 'NOT_NEEDED' };
  const r = f.routes;
  if (!r || !(Number(r.n) > 0 && Number(r.approved) >= Number(r.n))) return { state: 'LATER' };
  /* The drafts exist from the moment the day is sent (the day's sheet opens them any time), but they are
     sent the evening before, when the times are final: a far-off day only says so. */
  if (rel.future && !rel.isTomorrow && !(f.packet && f.packet.all_sent)) {
    return { state: 'LATER', concern: { code: 'PACKET_LATER', count: null, head: 'DRIVER & LYLE TEXTS LATER',
      says: 'The driver and Lyle texts go out the evening before, once the times are final.' } };
  }
  if (f.packet === null) return { state: 'UNKNOWN', concern: { code: 'PACKET_UNKNOWN', count: null, head: 'DRIVER & LYLE TEXTS',
    says: 'HSF could not read the driver and Lyle texts for this day.' } };
  const k = f.packet.kinds || {};
  const sent = ['DRIVER_GROUP', 'LYLE'].filter((x) => k[x] === 'SENT').length;
  if (f.packet.all_sent) return { state: 'DONE' };
  const stale = ['DRIVER_GROUP', 'LYLE'].some((x) => k[x] === 'STALE_NEW_PLAN');
  const action = { label: 'OPEN THE TEXTS', act: 'day-packet', date: f.date };
  if (f.packet.state === 'PLAN_CHANGING') {
    return { state: 'NOW', concern: { code: 'PACKET_PLAN_CHANGING', count: null, head: 'PLAN CHANGED, TEXTS NOT SENT YET',
      says: 'The day changed after the routes were sent. Send the updated routes; new driver and Lyle texts are drafted then.' },
      action: { label: 'REVIEW & SEND', act: 'go-routes', date: f.date } };
  }
  /* THE CREW TEXT LEADS (crew-text-1, owner 10/17). The one thing on this card a person does tonight is text the
     crew their schedule; it says so by day. Re-offered only when a barn time or a stop changed, and then the
     draft is only what changed. Lyle's text rides on the same screen. */
  const day = weekday(f.date);
  if (k.DRIVER_GROUP === 'STALE_NEW_PLAN') {
    return { state: 'NOW', concern: { code: 'PACKET_STALE', count: null, head: 'TEXT THE CREW WHAT CHANGED FOR ' + day.toUpperCase(),
      says: 'A barn time or a stop changed after you sent the crew text. The new text says only what changed; HSF sends nothing.' }, action };
  }
  if (stale) {
    return { state: 'NOW', concern: { code: 'PACKET_STALE', count: null, head: 'TEXTS STALE, NEW PLAN',
      says: 'The plan changed after you sent the driver or Lyle text. New drafts are ready; HSF sends nothing.' }, action };
  }
  if (k.DRIVER_GROUP !== 'SENT') {
    return { state: 'NOW', concern: { code: 'PACKET_TO_SEND', count: 2 - sent, head: 'TEXT THE CREW FOR ' + day.toUpperCase(),
      says: 'One group text from the approved routes: each driver\'s barn time and stops. Copy it, send it, then tap I SENT IT.' +
        (k.LYLE === 'SENT' ? '' : ' Lyle\'s text is on the same screen.') }, action };
  }
  return { state: 'NOW', concern: { code: 'PACKET_TO_SEND', count: 2 - sent,
    head: sent ? '1 OF 2 DRIVER & LYLE TEXTS SENT' : 'DRIVER & LYLE TEXTS READY',
    says: 'Two drafts from the plan as sent: one for the drivers, one for Lyle. Send them from your phone, then tap I SENT IT.' }, action };
}

/* FR1's verdict per driver. Silence is never READY: an unreadable answer is UNKNOWN, and a driver
   with no receipt is a driver whose phone needs attention. */
function stepPhones(f, rel) {
  if (rel.past || rel.departed) return { state: 'NOT_NEEDED' };
  /* The night before is when a phone can still be fixed; a receipt from Wednesday says nothing
     about Saturday, so days further out are LATER. */
  if (rel.future && !rel.isTomorrow) {
    return { state: 'LATER', concern: { code: 'PHONES_LATER', count: null, head: 'DRIVER PHONES LATER',
      says: 'Phones are checked the day before.' } };
  }
  const rows = f.phones;
  if (rows === null || rows === undefined) {
    return { state: 'UNKNOWN', concern: { code: 'PHONES_UNKNOWN', count: null, head: 'DRIVER PHONES NOT CHECKED',
      says: 'HSF could not check the drivers’ phones.' } };
  }
  const bad = rows.filter((p) => !p.ready);
  if (!bad.length) return { state: 'DONE' };
  const broken = bad.some((p) => p.owner === BRAY);
  return { state: 'NOW', owner: broken && bad.every((p) => p.owner === BRAY) ? BRAY : LYLE,
    concern: { code: 'PHONES_NEED_ATTENTION', count: bad.length,
      head: 'DRIVER PHONES ' + bad.length + (bad.length === 1 ? ' NEEDS' : ' NEED') + ' ATTENTION',
      says: firstOf(bad[0].driver_name) + '’s phone is not ready.' + (bad[0].action ? ' ' + bad[0].action : '') },
    action: { label: 'OPEN', act: 'cycle-phones' } };
}

function stepRun(f, rel) {
  const r = f.routes;
  if (rel.future) return { state: 'LATER' };
  if (!r) return { state: 'UNKNOWN' };
  const stops = Number(r.stops || 0), terminal = Number(r.terminal || 0);
  const unfinished = Number((f.closeout && f.closeout.unfinished) || 0);
  const open = Math.max(0, Number(r.approved || 0) - Number(r.closed || 0));
  if (stops && terminal >= stops && !unfinished && !open) return { state: 'DONE' };
  /* A delivery the driver may have made and never recorded is NEVER called lateness; its own
     card (STOP_LEFT_UNFINISHED) stays on TODAY and says what to do. */
  if (unfinished) {
    return { state: 'NOW', concern: { code: 'STOPS_NOT_RECORDED', count: unfinished,
      head: plural(unfinished, 'DELIVERY', 'DELIVERIES') + ' NOT RECORDED',
      says: 'Ring the driver and ask what happened. The card below has the details.' }, action: null };
  }
  if (stops && terminal >= stops && open) {
    /* A PAST DAY NOBODY CLOSED IS CLEANUP, NOT TODAY'S PROBLEM (operator-p0-operability-1).
       The day card leads with the oldest open past day, and this read "CONRAD HASN'T CLOSED HIS
       DAY" with the date only in the small line above it: a Saturday from four weeks ago read as a
       driver out on the road now. The phone cannot close a day that has rolled, so the thing to do
       is the day review that settles it (which also ends the card); the head names the driver AND
       the date, and the sentence says it is not about today. History is read, never rewritten. */
    if (rel.beforeYesterday) {
      const who = r.open_driver ? up(firstOf(r.open_driver)) : up(plural(open, 'DRIVER', 'DRIVERS'));
      return { state: 'NOW', concern: { code: 'DAY_NOT_CLOSED_HISTORICAL', count: open,
        head: who + ' \u2022 ' + monthDay(f.date) + ' CLOSEOUT NEEDS REVIEW',
        says: 'Every delivery on ' + dayWords(f.date) + ' was done and ' +
          (open === 1 ? 'the day was never closed on the phone. ' : open + ' drivers never closed the day on the phone. ') +
          'This is cleanup for that day, not a problem with today or Saturday: review it to confirm ' +
          'the money came back. Hours for a day never finished in the app stay unknown until they are entered.' },
        /* Weeks-old money cleanup is Bray's (MONEY_BACK / DRIVERS_PAID are his steps); Lyle sees who it waits on. */
        owner: BRAY,
        action: { label: 'REVIEW', act: 'day-review' } };
    }
    return { state: 'NOW', concern: { code: 'DAY_NOT_CLOSED', count: open,
      head: open === 1 ? (r.open_driver ? up(firstOf(r.open_driver)) + ' HASN’T CLOSED HIS DAY' : '1 DRIVER HASN’T CLOSED THE DAY')
        : open + ' DRIVERS HAVEN’T CLOSED THE DAY',
      says: 'Every delivery is done. Closing the day on the phone brings the money and hours back.' }, action: null };
  }
  if (!rel.departed) {
    return { state: 'WAITING', concern: { code: 'NOT_STARTED', count: stops, head: 'ROUTES GO OUT TODAY',
      says: plural(stops, 'delivery', 'deliveries') + ' on the drivers’ phones. Nothing needs you.' }, action: null };
  }
  return { state: 'RUNNING', concern: { code: 'ON_THE_ROAD', count: terminal,
    head: 'ON THE ROAD · ' + terminal + ' OF ' + stops + ' DONE', says: 'Nothing needs you.' }, action: null };
}

function stepMoney(f, rel) {
  if (rel.future) return { state: 'LATER' };
  const m = f.money;
  if (!m) return { state: 'UNKNOWN', concern: { code: 'MONEY_UNKNOWN', count: null, head: 'MONEY', says: 'HSF could not read this day’s money.' } };
  if (m.money_back) return { state: 'DONE' };
  return { state: 'NOW', concern: { code: 'MONEY_TO_CLOSE', count: m.money_back_kinds,
    head: 'MONEY ' + plural(m.money_back_kinds, 'THING', 'THINGS') + ' TO CLOSE', says: m.words.money_back },
    action: { label: 'CLOSE OUT', act: 'day-review' } };
}

function stepPay(f, rel) {
  if (rel.future) return { state: 'LATER' };
  const m = f.money;
  if (!m) return { state: 'UNKNOWN' };
  if (m.drivers_paid) return { state: 'DONE' };
  const unpaid = m.driver_pay.unpaid_drivers || [];
  const unknown = unpaid.filter((d) => d.still_owed_cents === null || d.still_owed_cents === undefined);
  if (unknown.length) {
    return { state: 'NOW', concern: { code: 'HOURS_NEEDED', count: unknown.length,
      head: 'HOURS NEEDED FOR ' + up(unknown[0].first_name),
      says: 'HSF cannot say how long ' + unknown[0].first_name + ' worked, so it cannot say what he is owed.' },
      /* THE HOURS THEMSELVES (DP1). This opened the day review, which has no hours control, so the
         button led to a sheet that could not do what the card asked. ENTER HOURS opens the one
         hours sheet, for this driver and this day. */
      action: unknown[0].driver_id
        ? { label: 'ENTER HOURS', act: 'dm-hours', driver: unknown[0].driver_id }
        : { label: 'OPEN THE DAY', act: 'day-review' } };
  }
  const total = unpaid.reduce((t, d) => t + Number(d.still_owed_cents || 0), 0);
  const first = unpaid[0];
  return { state: 'NOW', concern: { code: 'PAY_DRIVERS', count: unpaid.length,
    head: 'PAY ' + plural(unpaid.length, 'DRIVER', 'DRIVERS') + ' · ' + money(total),
    says: unpaid.map((d) => d.first_name + ' ' + money(d.still_owed_cents)).join(' · ') + '. Tips not included.' },
    /* PAYING HAPPENS ON THE ONE CLOSE-OUT SCREEN (owner 2026-10-12): the Drivers step has the hours, the text and PAID. */
    action: { label: first ? 'PAY ' + up(first.first_name) : 'OPEN THE DAY', act: 'day-review' } };
}

function stepClose(f, rel) {
  if (rel.future) return { state: 'LATER' };
  if (f.settlement && f.settlement.completed_at) return { state: 'DONE' };
  const m = f.money;
  return { state: 'NOW', concern: { code: 'CLOSE_THE_DAY', count: null, head: 'CLOSE THE DAY',
    says: (m && m.words && m.words.close) || 'Money back. Drivers paid.' },
    action: { label: 'CLOSE OUT DAY', act: 'day-review' } };
}

/* ------------------------------------------------------------------ THE FRIDAY FLOW, AND WHEN A DAY IS READY
 * (owner-review-train-3). For the next delivery date TODAY walks five words, in this order, and gets quieter
 * as each is done:
 *     BLOCKERS -> READY TO SEND -> CUSTOMER TEXTS -> DRIVER & LYLE TEXTS -> <WEEKDAY> READY
 * They are NOT a second set of steps: each word is a name for a run of the cycle's existing steps, so the
 * day card, the readiness summary and the notifications can never disagree about where a day is. */
export function weekdayUp(date) { return String(dayWords(date) || '').split(' ')[0].toUpperCase() || 'DAY'; }
export const FLOW_WORDS = ['BLOCKERS', 'READY TO SEND', 'CUSTOMER TEXTS', 'DRIVER & LYLE TEXTS'];
export function flowStageWords(date) { return [...FLOW_WORDS, weekdayUp(date) + ' READY']; }
/* Only what STOPS a send is a blocker. A day that simply has not been planned yet (or has a delivery on no
   route) is the next thing to do on the way to READY TO SEND, not a blocker. */
const ROUTES_AS_BLOCKERS = new Set(['ROUTES_BLOCKED', 'TRUCK_UNKNOWN', 'TRUCK_CHOICE']);
export function flowIndexOf(stage, concern) {
  switch (stage) {
    case 'ORDERS': case 'DRIVERS_NEEDED': case 'DRIVERS_CONTACTED': case 'DRIVERS_CONFIRMED': return 0;
    case 'ROUTES_READY': return concern && ROUTES_AS_BLOCKERS.has(concern.code) ? 0 : 1;
    case 'CUSTOMER_TEXTS_SENT': return 2;
    case 'DRIVER_LYLE_PACKET': case 'DRIVER_PHONES_READY': return 3;
    default: return 4;
  }
}

/* THE ONE READINESS SUMMARY. A delivery day is READY only when EVERY gate below is done (or not needed):
 *   ORDERS_VALID     nothing unpriced, no thank-you owed, no long-distance order still on the day after the
 *                    customer said no or never answered
 *   FEES_RESOLVED    no FEE TEXT TO SEND and nothing WAITING FOR AN ANSWER for that date. A customer who said no,
 *                    or whose silence the owner recorded (NO_RESPONSE), is resolved here and is an order to
 *                    decide above; an ACCEPTED fee is on the order
 *   DRIVERS_ENOUGH   enough drivers who can drive (driverCoverage(): the single adapter to swap for CAN_DRIVE)
 *   TRUCKS_KNOWN     every driver the day uses has a truck size HSF can plan with
 *   PLAN_SENT        the plan is approved and sent, and nothing changed since
 *   CUSTOMER_TEXTS   the day-before customer texts are handled (sent or skipped in the message queue)
 *   PACKET_SENT      the driver group text AND Lyle's text are sent for the plan as it now stands
 *   PHONES_READY     every driver's phone is ready (the existing FR1 verdict)
 * Weather never appears here, and neither does any history: they cannot block. A state of UNKNOWN is never
 * ready. Pure. `steps` are the cycle's own step results, so the cycle and this can never differ. */
function readinessFrom(f, rel, st) {
  const g = orderGates(f);
  const done = (x) => DONE_LIKE.has(x);
  const firstNot = (arr) => arr.find((x) => !done(x.state)) || { state: 'DONE' };
  const coverage = [st.needed, st.contacted, st.confirmed];
  const driversStep = coverage.every((x) => done(x.state)) ? { state: 'DONE' } : firstNot(coverage);
  const truckBlocked = !!((f.trucks && Array.isArray(f.trucks.unknown) && f.trucks.unknown.length) ||
    (st.needed.concern && st.needed.concern.code === 'DRIVER_TRUCK_NEEDED'));
  const planConcern = st.routes.concern && st.routes.concern.code;
  const planState = planConcern === 'TRUCK_UNKNOWN' || planConcern === 'TRUCK_CHOICE' ? 'DONE' : st.routes.state;
  const gate = (key, label, flow, state, extra = {}) => ({ key, label, flow, state, done: done(state), ...extra });
  const gates = [
    gate('ORDERS_VALID', 'Orders valid', 0, !g ? 'UNKNOWN' : (g.orders_valid ? 'DONE' : 'NOW'),
      g ? { referrals_not_driving: g.referrals.length } : {}),
    gate('FEES_RESOLVED', 'Long-distance fees settled', 0, !g ? 'UNKNOWN' : (g.fees_resolved ? 'DONE' : 'NOW'),
      g ? { to_text: g.feeOpen.filter((r) => r.phase === 'TEXT').length, waiting: g.feeOpen.filter((r) => r.phase === 'WAITING').length } : {}),
    gate('DRIVERS_ENOUGH', 'Enough drivers can drive', 0, driversStep.state),
    gate('TRUCKS_KNOWN', 'Trucks known', 0, truckBlocked ? 'NOW' : 'DONE'),
    gate('PLAN_SENT', 'Plan approved and sent', planConcern && ROUTES_AS_BLOCKERS.has(planConcern) ? 0 : 1, planState),
    gate('CUSTOMER_TEXTS', 'Day-before customer texts handled', 2, st.texts.state),
    gate('PACKET_SENT', 'Driver and Lyle texts sent', 3, st.packet.state),
    gate('PHONES_READY', 'Driver phones ready', 3, st.phones.state)
  ];
  const ready = gates.every((x) => x.done);
  const open = gates.find((x) => !x.done);
  return { ready, gates, flow_at: ready ? 4 : open.flow,
    open_gates: gates.filter((x) => !x.done).map((x) => x.key) };
}

/* The public form: facts in, summary out. `today` is the business date. */
export function saturdayReadiness(facts, { today } = {}) {
  const f = facts || {};
  const date = f.date;
  const rt = f.routes || {};
  const rel = {
    past: date < today, isToday: date === today, isTomorrow: date === addDays(today, 1), future: date > today,
    departed: Number(rt.departed || 0) > 0 || (date <= today && (Number(rt.delivered || 0) > 0 || Number(rt.closed || 0) > 0))
  };
  const cov = driverCoverage(f);
  const r = readinessFrom(f, rel, {
    orders: stepOrders(f), needed: cov[0], contacted: cov[1], confirmed: cov[2],
    routes: stepRoutes(f), texts: stepTexts(f, rel), packet: stepPacket(f, rel), phones: stepPhones(f, rel) });
  const words = flowStageWords(date);
  return { date, ready: r.ready, stage: words[r.flow_at], flow_at: r.flow_at, flow: words, gates: r.gates, open_gates: r.open_gates };
}

/* ------------------------------------------------------------------ THE CYCLE */

export function dayCycle(facts, { viewer = null, today } = {}) {
  const f = facts || {};
  const date = f.date;
  /* THE DAY HAS RUN once a driver left, a delivery was finished, or a driver closed his day (DP1).
     Departure alone was the test, and a driver can deliver everything and record no departure (GO
     and START THE ROUTE did not write one): a finished Wednesday then asked for its drivers'
     phones to be made ready. A delivery that is done is evidence the day ran. */
  const rt = f.routes || {};
  const rel = {
    past: date < today, isToday: date === today, isTomorrow: date === addDays(today, 1),
    /* Older than yesterday: the phone still serves yesterday's route (route/current.js floor), so a
       driver can still FINISH DAY it; a day before that is history (operator-p0-operability-1). */
    beforeYesterday: date < addDays(today, -1),
    future: date > today,
    departed: Number(rt.departed || 0) > 0 || (date <= today && (Number(rt.delivered || 0) > 0 || Number(rt.closed || 0) > 0))
  };
  /* THE STAFFING ANSWER IS BEING WORKED OUT AGAIN (DP1), for a day it still matters to. The screen
     reads this to ask again a moment later, instead of promising "the new answer arrives by itself"
     and then never looking. */
  const allSent = Number(rt.n) > 0 && Number(rt.approved) >= Number(rt.n);
  const base = { date, day_words: dayWords(date), short: short(date), basis: f.basis || 'CHEAP',
    staffing_pending: !rel.past && !rel.departed && !allSent && !!f.orders && Number(f.orders.n) > 0 &&
      !(f.staffing && f.staffing.known && f.staffing.fresh) };

  /* TERMINAL. A confirmed day is closed whatever else is open. */
  if (f.settlement && f.settlement.completed_at) {
    return { ...base, stage: 'DAY_CLOSED', terminal: true, done: STAGES.slice(),
      steps: STAGES.map((step) => ({ step, state: 'DONE' })),
      concern: { code: 'DAY_CLOSED', count: null, head: short(date) + ' CLOSED', says: 'This day is closed.' },
      action: null, owner: STAGE_OWNER.DAY_CLOSED, waiting_on: null, progress: 12 };
  }

  /* NOTHING BOOKED. Asking anybody anything about an empty day creates work for nobody. */
  const empty = f.orders && !Number(f.orders.n) && !Number((f.routes && f.routes.stops) || 0);
  if (empty) {
    return { ...base, stage: 'ORDERS', terminal: false, empty: true, done: [],
      steps: STAGES.map((step) => ({ step, state: 'NOT_NEEDED' })),
      concern: { code: 'NO_DELIVERIES', count: 0, head: 'NOTHING BOOKED', says: 'No deliveries on this day.' },
      action: null, owner: LYLE, waiting_on: null, progress: 0 };
  }

  const [needed, contacted, confirmed] = driverCoverage(f);
  const orders = stepOrders(f), routes = stepRoutes(f), texts = stepTexts(f, rel), packet = stepPacket(f, rel), phones = stepPhones(f, rel);
  const readiness = readinessFrom(f, rel, { orders, needed, contacted, confirmed, routes, texts, packet, phones });
  const ready = readiness.ready
    ? { state: rel.future ? 'DONE' : 'NOT_NEEDED' }
    : { state: readiness.gates.some((g) => g.state === 'UNKNOWN') ? 'UNKNOWN' : 'LATER' };
  const computed = {
    ORDERS: orders, DRIVERS_NEEDED: needed, DRIVERS_CONTACTED: contacted, DRIVERS_CONFIRMED: confirmed,
    ROUTES_READY: routes, CUSTOMER_TEXTS_SENT: texts, DRIVER_LYLE_PACKET: packet, DRIVER_PHONES_READY: phones, READY_FOR_TOMORROW: ready,
    ROUTES_COMPLETE: stepRun(f, rel), MONEY_BACK: stepMoney(f, rel), DRIVERS_PAID: stepPay(f, rel),
    DAY_CLOSED: stepClose(f, rel)
  };
  /* Once the day has run, the pre-run steps are history: a past day is judged from the run on. */
  if (rel.past || rel.departed) {
    for (const k of ['DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'CUSTOMER_TEXTS_SENT', 'DRIVER_LYLE_PACKET', 'DRIVER_PHONES_READY', 'READY_FOR_TOMORROW']) {
      if (!DONE_LIKE.has(computed[k].state)) computed[k] = { state: 'NOT_NEEDED' };
    }
    if (rel.past && computed.ORDERS.state !== 'DONE') computed.ORDERS = { state: 'NOT_NEEDED' };
  }

  /* BOOKED, AND NOBODY IS SET TO TAKE IT: said before the morning of the day (the upcoming-day
     sentinel, folded in rather than raised as its own card). When tomorrow or today has orders on
     no approved route and the driver steps cannot be read yet, the card says what is true and
     offers the plan, instead of "staffing updating". */
  const unrouted = Number((f.orders && f.orders.unrouted) || 0);
  if ((rel.isToday || rel.isTomorrow) && !rel.departed && unrouted) {
    /* PLANNING THE DAY IS LYLE'S, whichever driver stage it stands in front of. */
    const sentinel = { state: 'NOW', owner: LYLE, concern: { code: 'DELIVERIES_NOT_PLANNED', count: unrouted,
      head: plural(unrouted, 'DELIVERY', 'DELIVERIES') + (unrouted === 1 ? ' HAS' : ' HAVE') + ' NO DRIVER OR ROUTE',
      says: 'Booked for ' + (rel.isToday ? 'today' : 'tomorrow') + ' and nobody is set to take ' +
        (unrouted === 1 ? 'it' : 'them') + '. Plan the day, move ' + (unrouted === 1 ? 'it' : 'them') + ', or cancel.' },
      action: { label: 'PLAN THE DAY', act: 'go-routes' } };
    for (const k of ['DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED']) {
      if (computed[k].state === 'UNKNOWN') computed[k] = k === 'DRIVERS_NEEDED' ? sentinel : { state: 'LATER' };
    }
    if (computed.ROUTES_READY.state === 'NOW' && computed.ROUTES_READY.concern &&
        computed.ROUTES_READY.concern.code === 'PLAN_THE_DAY') computed.ROUTES_READY = sentinel;
  }

  const steps = STAGES.map((step) => ({ step, state: computed[step].state }));
  const done = [];
  for (const s of steps) { if (DONE_LIKE.has(s.state)) done.push(s.step); else break; }

  /* THE STAGE: the first step that needs something now (or cannot be known). When everything
     left is LATER, the day is ready so far, and the card says what happens next without a button. */
  const live = steps.find((s) => !DONE_LIKE.has(s.state) && s.state !== 'LATER');
  const firstLater = steps.find((s) => s.state === 'LATER');
  let stage = live ? live.step : (firstLater ? firstLater.step : 'DAY_CLOSED');
  let step = computed[stage];
  if (!live && rel.future) {
    /* Everything that can be done before the day is done. */
    if (DONE_LIKE.has(computed.READY_FOR_TOMORROW.state)) {
      stage = 'READY_FOR_TOMORROW';
      step = { state: 'DONE', concern: { code: 'READY', count: null,
        head: weekdayUp(date) + ' READY',
        says: plural(Number((f.routes && f.routes.n) || 0), 'driver', 'drivers') + ' · ' +
          plural(Number((f.routes && f.routes.stops) || 0), 'delivery', 'deliveries') +
          (rel.isTomorrow ? ' · texts sent · phones ready.' : '.') }, action: null };
    } else if (firstLater && computed[firstLater.step].concern) {
      step = { ...computed[firstLater.step], action: null };
    } else {
      step = { state: 'LATER', concern: { code: 'LATER', count: null, head: 'READY SO FAR',
        says: 'Nothing needs you until closer to the day.' }, action: null };
    }
  }

  const owner = step.owner || STAGE_OWNER[stage] || LYLE;
  const concern = step.concern || { code: stage, count: null, head: STAGE_WORDS[stage] || stage, says: '' };
  let action = step.action ? { ...step.action, date, owner } : null;
  let waitingOn = null;
  /* THE OWNER SPLIT, SAID BUT NEVER A LOCK (owner, 2026-10-03). The other person's step names who
     it is waiting on, and the button stays: a card nobody on this phone can act on blocked a send the
     night before a delivery ("waiting on Lyle" for a long-distance price, and no way to price it). */
  if (action && viewer && (viewer === LYLE || viewer === BRAY) && owner !== viewer) {
    waitingOn = owner;
    /* Narrowed for the night before 10/3: the long-distance price keeps its button for either
       person; every other step still waits (HSF_SATURDAY_1003_DEFECTS.md, make it general). */
    if (!NO_LOCK_ACTS.has(action.act)) action = null;
  }
  if (waitingOn) {
    concern.says = 'Waiting on ' + PERSON[waitingOn] + ': ' + (concern.says || concern.head);
  }
  const preRun = ['ORDERS', 'DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'ROUTES_READY', 'CUSTOMER_TEXTS_SENT',
    'DRIVER_LYLE_PACKET', 'DRIVER_PHONES_READY', 'READY_FOR_TOMORROW'].includes(stage) && !rel.past && !rel.departed;
  /* THE FRIDAY FLOW'S OWN WORDS while the day is still being made ready: BLOCKERS, READY TO SEND, CUSTOMER TEXTS,
     DRIVER & LYLE TEXTS, <WEEKDAY> READY. Once the day runs, the stage's own words take over. */
  const flowWords = flowStageWords(date);
  const flowAt = !preRun ? null : (stage === 'READY_FOR_TOMORROW' ? 4 : flowIndexOf(stage, concern));
  return {
    ...base, stage,
    /* A card about a past day never wears a present-tense stage word (operator-p0-operability-1). */
    stage_words: concern.code === 'DAY_NOT_CLOSED_HISTORICAL' ? 'PAST DAY' : (flowAt !== null ? flowWords[flowAt] : STAGE_WORDS[stage]),
    flow: flowAt === null ? null : { stages: flowWords, at: flowAt, words: flowWords[flowAt] },
    readiness: { ready: readiness.ready, stage: flowWords[readiness.flow_at], flow_at: readiness.flow_at, gates: readiness.gates },
    plan_today: rel.isToday && Array.isArray(f.day_plan) && f.day_plan.length ? f.day_plan : null,
    terminal: false, done, steps,
    state: waitingOn ? 'WAITING_ON_OTHER' : step.state,
    concern, action, owner, waiting_on: waitingOn ? (waitingOn === BRAY ? 'BRAY' : 'LYLE') : null,
    progress: STAGES.indexOf(stage) + 1
  };
}

/* ------------------------------------------------------------------ WHICH DAY (the Sunday jump)
 *   1. today, if today's routes are out (a running day and its evening closeout);
 *   2. else tomorrow, if it has deliveries and is not ready (the night before is time-critical);
 *   3. else the OLDEST past day nobody has closed (Sunday shows last Saturday until it is closed);
 *   4. else the next delivery day.
 * Pure. The other live day becomes one quiet line, never a second card. */
export function pickFocus({ today, todayRunning = false, todayClosed = false, todayNeedsWork = false,
                            tomorrowHasDeliveries = false, tomorrowReady = true, openPastDays = [], nextDay = null }) {
  const tomorrow = addDays(today, 1);
  const oldestPast = (openPastDays || []).filter((d) => d < today).sort()[0] || null;
  let focus;
  if (todayRunning && !todayClosed) focus = today;
  /* A day booked for TODAY that is not ready is the most time-critical thing there is. */
  else if (todayNeedsWork) focus = today;
  else if (tomorrowHasDeliveries && !tomorrowReady) focus = tomorrow;
  else if (oldestPast) focus = oldestPast;
  else focus = nextDay || tomorrow;
  const others = [todayNeedsWork ? today : null, oldestPast, tomorrowHasDeliveries ? tomorrow : null, nextDay]
    .filter((d) => d && d !== focus);
  return { focus, also: others[0] || null };
}

/* THE NEXT DELIVERY DAY AFTER TODAY, for pickFocus's `nextDay` (owner cycle defect 4). TODAY passed
   the Saturday on its stage card, and on a Saturday that is today: once today was closed, pickFocus
   gave way to "the next delivery day" and landed straight back on the closed day. The next day is
   strictly after today: this Saturday while it is still ahead, next Saturday once it is today. A
   Saturday already behind the viewed day has no next day here (null), as before. */
export function nextDeliveryDay(satDate, today) {
  if (!satDate || !today) return null;
  if (satDate > today) return satDate;
  if (satDate === today) return addDays(satDate, 7);
  return null;
}

/* One quiet line for the other live day. */
export function alsoLine(cycle) {
  if (!cycle || cycle.empty || cycle.terminal) return null;
  const when = cycle.short.charAt(0) + cycle.short.slice(1).toLowerCase();
  /* The historical head already names the date; here it is said once, as what it is. */
  if (cycle.concern && cycle.concern.code === 'DAY_NOT_CLOSED_HISTORICAL') {
    const who = String(cycle.concern.head || '').split(' \u2022 ')[0];
    return 'Also: ' + when + ': closeout needs review (' + who.charAt(0) + who.slice(1).toLowerCase() + ').';
  }
  return 'Also: ' + when + ': ' + cycle.concern.head;
}

/* The stored staffing row, read defensively: fields this card does not know are ignored, and a
   missing or unreadable row is unknown, never enough. */
export function staffingFacts(stored, toAsk = []) {
  if (!stored) return null;
  const d = stored.decision || null;
  if (!d) return { known: false, fresh: false, state: null, to_ask: [] };
  const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  return { known: true, fresh: stored.fresh === true, state: typeof d.state === 'string' ? d.state : null,
    required_more: num(d.required_more), confirmed: num(d.confirmed),
    base: d.base && typeof d.base === 'object' ? { keeps_every_promise: d.base.keeps_every_promise,
      deliveries_left_over: d.base.deliveries_left_over } : null,
    /* The answer's own coverage (OS1 review S1): a base-search miss means the searched plan covers
       the day, and `uncovered` is what the confirmed crew really cannot take. */
    base_search_miss: d.base_search_miss === true,
    uncovered: Array.isArray(d.uncovered) ? d.uncovered.slice() : null,
    /* A keep-or-release decision (OS1 review S2): the mode, the stored question, and its words. */
    mode: typeof d.mode === 'string' ? d.mode : null,
    decision_needed: d.decision_needed && typeof d.decision_needed === 'object' ? d.decision_needed : null,
    words: d.words && typeof d.words === 'object' ? { headline: d.words.headline || null, detail: d.words.detail || null } : null,
    /* Confirmed drivers the crew's plan puts to work on a truck HSF cannot plan with (DP1). */
    crew_truck_needed: Array.isArray(d.crew_truck_needed)
      ? d.crew_truck_needed.filter((x) => x && x.driver_id).map((x) => ({ driver_id: x.driver_id, name: x.name || null })) : [],
    to_ask: toAsk };
}

/* THE TODAY STAGE LINE BEFORE ANYTHING IS PLANNED, FROM THE SAME STORED ANSWER AS THE DAY CARD
 * (OS1 review S6). It was "N drivers can drive" from a count of YES rows, beside a day card that
 * could say NEED 1 DRIVER or KEEP OR RELEASE. A YES is not a confirmed, plannable driver, and the
 * count knows nothing of promises. Pure: `stored` is storedStaffing()'s { decision, fresh }. */
export function planStageLabel(stored) {
  const d = stored && stored.decision;
  if (!d) return 'Staffing is being worked out';
  if (!stored.fresh) return 'Staffing is updating';
  const n = Number(d.confirmed) || 0;
  const conf = n + (n === 1 ? ' driver confirmed' : ' drivers confirmed');
  if (d.mode === 'KEEP_OR_RELEASE' || (d.decision_needed && d.decision_needed.kind === 'KEEP_OR_RELEASE')) {
    return conf + ', a keep-or-release decision is waiting';
  }
  if (d.state === 'ENOUGH' || d.state === 'SUGGESTED') {
    const left = d.base_search_miss ? 0 : (Array.isArray(d.uncovered) ? d.uncovered.length : 0);
    return left ? conf + ', ' + left + (left === 1 ? ' delivery' : ' deliveries') + ' not covered' : conf;
  }
  if (d.state === 'REQUIRED') {
    const m = Number(d.required_more);
    if (d.mode === 'REPLACE' || m === 0) return conf + ', a different driver needed';
    return conf + ', ' + (m > 0 ? m + ' more needed' : 'more drivers needed');
  }
  if (d.state === 'NO_DELIVERIES') return 'Nothing booked for this Saturday';
  return 'Staffing needs a look';
}

/* ------------------------------------------------------------------ THE FACTS
 * Everything starts at once, so the coalescer sends it as few batches as the dependencies allow.
 * `have` carries reads TODAY already made (messages due, open obligations, unfinished stops, FR1
 * phone rows for a date) so they are never asked twice. */
/* The long-distance fee per far order on a date, from the fee flow's own records. See FEE_BLOCKING above. */
export async function feeRowsFor(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT o.id AS order_id, o.customer_name, o.distance_state AS st,
            q.road_minutes, q.proposed_fee_cents,
            f.outcome, f.quoted_fee_cents
       FROM orders o
       LEFT JOIN order_distance_quotes q
         ON q.id = (SELECT q2.id FROM order_distance_quotes q2 WHERE q2.order_id = o.id ORDER BY q2.quote_version DESC LIMIT 1)
       LEFT JOIN delivery_fee_quotes f
         ON f.id = (SELECT f2.id FROM delivery_fee_quotes f2 WHERE f2.order_id = o.id AND f2.distance_quote_id = q.id
                     ORDER BY f2.quoted_at DESC, f2.rowid DESC LIMIT 1)
      WHERE COALESCE(o.planned_date, o.requested_date) = ?
        AND o.distance_state IS NOT NULL AND o.distance_state NOT IN ('LOCAL', 'UNCHECKED')
        AND o.order_status NOT IN ('CANCELED', 'VOID') AND o.archived_at IS NULL
        AND COALESCE(o.pre_cutover, 0) = 0 AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.practice_session_id IS NULL
      ORDER BY o.id`
  ).bind(date).all();
  return results.map((r) => {
    const settled = r.st === 'FEE_ACCEPTED' || r.st === 'FEE_WAIVED';
    const unmeasured = r.road_minutes === null || r.road_minutes === undefined || r.st === 'NEEDS_REVIEW';
    let phase;
    if (settled) phase = 'ACCEPTED';
    else if (unmeasured) phase = 'ADDRESS';
    else if (r.outcome === null || r.outcome === undefined) phase = r.quoted_fee_cents === null || r.quoted_fee_cents === undefined ? 'TEXT' : 'WAITING';
    else phase = FEE_DECIDE.has(r.outcome) ? r.outcome : (r.outcome === 'ACCEPTED' ? 'ACCEPTED' : 'DECLINED_OTHER');
    return { order_id: r.order_id, first_name: properFirstName(r.customer_name) || null, phase, outcome: r.outcome || null,
      road_minutes: r.road_minutes === null || r.road_minutes === undefined ? null : Number(r.road_minutes),
      fee_cents: r.quoted_fee_cents !== null && r.quoted_fee_cents !== undefined ? Number(r.quoted_fee_cents)
        : (r.proposed_fee_cents === null || r.proposed_fee_cents === undefined ? null : Number(r.proposed_fee_cents)) };
  });
}

/* What only a SENT day has: the trucks of the drivers it uses, the day packet's states, and (on the day itself)
   the plan's own words for who comes first, who reloads, who leaves when and who returns when. Cheap for a day
   with no approved routes: one query. */
export async function sentDayFacts(db, date, { today, currentGeneration = null } = {}) {
  const plan = await committedPlan(db, date);
  if (!plan) return { trucks: { unknown: [] }, packet: { state: 'NO_ROUTES', all_sent: false, kinds: {} }, day_plan: null };
  /* The trucks and the day packet asked together (today-speed-2). */
  const packetP = loadDayPacket(db, date, { now: Date.now() });
  packetP.catch(() => {});
  const truckMap = await trucksByDriver(db, { date }).catch(() => new Map());
  /* A DRIVER WITH TWO MEASURED TRUCKS IS NOT A DRIVER WITH NO TRUCK SIZE (walkthrough 2026-10-22, finding 6). Nobody has
     said which one he brings on this day, so `trucksByDriver` resolves none; the question is "which truck", never "add the
     truck". Each such driver carries his measured trucks so the card can say so. */
  const allTrucks = await allTrucksByDriver(db).catch(() => new Map());
  const unknown = plan.assignments.filter((a) => {
    const t = truckMap.get(a.driver_id);
    const cap = t ? planningCapacityOf(t) : null;
    return cap === null || cap === undefined;
  }).map((a) => {
    const measured = (allTrucks.get(a.driver_id) || []).filter((t) => planningCapacityOf(t) !== null)
      .map((t) => ({ truck_id: t.id, described_as: describeTruck(t), capacity_juniors: planningCapacityOf(t) }));
    return { driver_id: a.driver_id, name: a.driver_name,
      needs_choice: !truckMap.get(a.driver_id) && measured.length >= 2, trucks: measured };
  });
  let packet = null;
  try {
    const { states } = await packetP;
    packet = { state: states.state, all_sent: !!states.all_sent,
      kinds: Object.fromEntries(Object.entries(states.kinds || {}).map(([k, v]) => [k, v.state])) };
  } catch { packet = null; }
  return { trucks: { unknown }, packet, day_plan: date === today ? dayPlanLines(plan) : null };
}

/* THE DELIVERY MORNING, IN THE PLAN'S OWN WORDS. Earliest arrival first. Times are the sent plan's own. */
/* "2 Juniors" / "1 Junior" / "2.5 Juniors": what a measured truck carries, in the words on the order. */
export function juniorsWords(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 'size not known';
  const shown = Math.round(v * 10) / 10;
  return shown + (shown === 1 ? ' Junior' : ' Juniors');
}

export function dayPlanLines(plan) {
  const min = (t) => { const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim()); return m ? (Number(m[1]) % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null; };
  return plan.assignments.map((a) => {
    const segs = a.load_segments || [];
    const name = String(a.driver_name || '').replace(/^ZZ\s+/i, '').split(/\s+/)[0] || 'Driver';
    /* The barn time the driver was TOLD (operator-walkthrough-fixes-1), the same one his phone shows; the plan's own start
       is kept beside it. */
    return { driver_id: a.driver_id, first_name: name,
      barn_at: (a.told_barn_at !== undefined ? a.told_barn_at : (a.starts_at_barn ? toldClockFromPlan(a.starts_at_barn) : null)) || null,
      plan_barn_at: a.starts_at_barn || null,
      out_at: (segs[0] && segs[0].leaves_barn) || null,
      reloads: segs.filter((s) => s.is_reload).map((r) => {
        const prev = segs.find((x) => x.segment === r.segment - 1);
        return { at: r.at_home_base === false ? (r.loading_starts || null) : ((prev && prev.back_at_barn) || r.loading_starts || null),
          out_at: r.leaves_barn || null, place: r.at_home_base === false ? (r.load_point_name || 'the reload point') : null };
      }),
      back_at: (segs.length && segs[segs.length - 1].back_at_barn) || a.finishes || null };
  }).sort((x, y) => (min(x.barn_at) ?? 1e9) - (min(y.barn_at) ?? 1e9) || x.first_name.localeCompare(y.first_name));
}

export async function loadDayFacts(db, date, { today, have = {}, currentGeneration = null } = {}) {
  const quiet = (p) => Promise.resolve(p).catch(() => null);
  const ordersP = quiet(db.prepare(
    `SELECT COUNT(*) AS n,
            (SELECT COUNT(*) FROM operator_obligations b JOIN orders o2 ON o2.id = b.entity_id
              WHERE b.type = 'LONG_DISTANCE_PRICE_REQUIRED' AND b.entity_type = 'order' AND b.completed_at IS NULL
                AND COALESCE(o2.planned_date, o2.requested_date) = ?) AS fees,
            (SELECT b.entity_id FROM operator_obligations b JOIN orders o3 ON o3.id = b.entity_id
              WHERE b.type = 'LONG_DISTANCE_PRICE_REQUIRED' AND b.entity_type = 'order' AND b.completed_at IS NULL
                AND COALESCE(o3.planned_date, o3.requested_date) = ? LIMIT 1) AS fee_order,
            /* booked and on no approved route for this day (the upcoming-day sentinel's question) */
            SUM(CASE WHEN o.order_status IN ('NEW', 'ACKNOWLEDGED', 'ASSIGNED') AND o.practice_session_id IS NULL
                      AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                                       WHERE s.order_id = o.id AND r.route_date = ? AND r.status = 'APPROVED'
                                         AND UPPER(s.status) <> 'CANCELED')
                     THEN 1 ELSE 0 END) AS unrouted
       FROM orders o
      WHERE COALESCE(o.planned_date, o.requested_date) = ?
        AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
        AND o.order_status NOT IN ('CANCELED', 'VOID')
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(date, date, date, date).first());
  const routesP = quiet(db.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN r.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
            (SELECT COUNT(*) FROM route_stops s JOIN routes r2 ON r2.id = s.route_id
              WHERE r2.route_date = ? AND r2.status != 'CANCELED') AS stops,
            (SELECT COUNT(*) FROM route_stops s JOIN routes r3 ON r3.id = s.route_id
              WHERE r3.route_date = ? AND r3.status != 'CANCELED'
                AND UPPER(s.status) IN ('COMPLETE', 'CANCELED', 'RESOLVED')) AS terminal,
            (SELECT COUNT(*) FROM route_stops s JOIN routes r8 ON r8.id = s.route_id
              WHERE r8.route_date = ? AND r8.status = 'APPROVED' AND UPPER(s.status) = 'COMPLETE') AS delivered,
            (SELECT COUNT(*) FROM route_day_close c JOIN routes r4 ON r4.id = c.route_id
              WHERE r4.route_date = ? AND r4.status = 'APPROVED') AS closed,
            (SELECT COUNT(*) FROM route_departures dep JOIN routes r5 ON r5.id = dep.route_id
              WHERE r5.route_date = ? AND r5.status = 'APPROVED' AND dep.departed_at IS NOT NULL) AS departed,
            (SELECT d.display_name FROM routes r6 JOIN drivers d ON d.id = r6.driver_id
              WHERE r6.route_date = ? AND r6.status = 'APPROVED'
                AND NOT EXISTS (SELECT 1 FROM route_day_close c2 WHERE c2.route_id = r6.id) LIMIT 1) AS open_driver,
            (SELECT COUNT(*) FROM operator_obligations b JOIN routes r7 ON r7.id = b.entity_id
              WHERE b.type = 'REAPPROVE' AND b.completed_at IS NULL AND r7.route_date = ?) AS reapprove_open
       FROM routes r
      WHERE r.route_date = ? AND r.status != 'CANCELED'
        AND r.practice_session_id IS NULL AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(date, date, date, date, date, date, date, date).first());
  const future = date >= today;
  const unpricedP = future ? quiet(unpricedOrders(db, date)) : Promise.resolve([]);
  /* THE STORED STAFFING ANSWER, read and never recomputed; outreach only adds who was asked. */
  const storedP = future ? quiet(storedStaffing(db, date)) : Promise.resolve(null);
  const staffingP = future ? quiet(outreachView(db, date, { today })) : Promise.resolve(null);
  const phonesP = have.phones !== undefined ? Promise.resolve(have.phones)
    : (future ? quiet(phoneReadinessForDay(db, { date, currentGeneration })) : Promise.resolve([]));
  const unfinishedP = have.unfinished ? Promise.resolve(have.unfinished)
    : (date <= today ? quiet(unfinishedStops(db, { date })) : Promise.resolve([]));
  const moneyP = date <= today ? quiet(dayCloseFacts(db, date)) : Promise.resolve(null);
  const settledP = date <= today ? quiet(daySettlement(db, date)) : Promise.resolve(null);
  const messagesP = have.messagesDue ? Promise.resolve(have.messagesDue) : Promise.resolve(null);
  /* THE FEE FLOW AS THE DAY'S STATE, and the sent day's trucks, packet and plan (owner-review-train-3). */
  const feeP = future ? quiet(feeRowsFor(db, date)) : Promise.resolve([]);
  const sentP = future ? quiet(sentDayFacts(db, date, { today, currentGeneration })) : Promise.resolve({ trucks: { unknown: [] }, packet: undefined, day_plan: null });
  /* REFERRED CUSTOMERS WHOSE REFERRER IS NOT DRIVING THIS DAY: the open obligation's entity_id is '<order>|<day>'. */
  const refP = future ? quiet(db.prepare(
    `SELECT b.entity_id, o.customer_name, d.display_name AS driver_name
       FROM operator_obligations b
       JOIN orders o ON o.id = substr(b.entity_id, 1, instr(b.entity_id, '|') - 1)
       LEFT JOIN drivers d ON d.id = o.preferred_driver_id
      WHERE b.type = 'REFERRER_NOT_DRIVING' AND b.completed_at IS NULL AND b.entity_id LIKE ?`
  ).bind('%|' + date).all().then((x) => x.results || [])) : Promise.resolve([]);

  const [o, r, unpriced, view, phones, unfinished, moneyFacts, settlement, messages, stored, feeRows, sentDay, refRows] = await Promise.all([
    ordersP, routesP, unpricedP, staffingP, phonesP, unfinishedP, moneyP, settledP, messagesP, storedP, feeP, sentP, refP]);

  const acks = Array.isArray(messages) ? messages.filter((m) => m.kind === 'ACKNOWLEDGMENT' && m.delivery_date === date && m.due_status !== 'SENT') : [];
  const dayBefore = Array.isArray(messages) ? messages.filter((m) => /^DAY_BEFORE/.test(String(m.kind || '')) &&
    m.delivery_date === date && m.due_status !== 'SENT') : [];
  /* WHO THIS DAY IS WAITING ON, in three plain states: somebody the plan needs and nobody has
     asked (TO_ASK), somebody asked with no answer (WAITING), somebody who answered anything but
     yes (ANSWERED). A yes is not listed: it becomes a confirmed driver and a new staffing answer. */
  const askState = (c) => {
    const liveOffer = c.live && c.live.kind === 'WORK_OFFER';
    if (c.status === 'WORK_CONFIRMED' || c.status === 'ASSIGNED') return null;
    /* ASKED IN THE GROUP TEXT COUNTS (owner rule 2026-10-11): I SENT IT on the one group text writes every recipient's ask as a
       group-text row, not a per-driver work offer, and a driver the plan needs who was asked that way is waiting on his answer.
       Read only as a work offer, the card said nobody was left to ask the moment the text was sent. */
    if (c.status === 'WORK_OFFERED' || (c.status === 'ASKED' && (liveOffer || c.outreach_type === 'WORK_OFFER'))) return 'WAITING';
    /* "Not sure" to work the plan needs is an answer, and it is not a yes. */
    if (c.outreach_type === 'WORK_OFFER' && !c.live && c.status === 'UNSURE') return 'ANSWERED';
    if (c.outreach_type === 'WORK_OFFER' && !c.live) return 'TO_ASK';
    return null;
  };
  const toAsk = view && Array.isArray(view.candidates)
    ? view.candidates.filter((c) => askState(c))
      .map((c) => ({ driver_id: c.driver_id, name: c.name, status: c.status, ask_state: askState(c),
        truck_estimated: c.truck === 'ESTIMATED',
        asked_at: c.live ? (c.live.sent_at || c.live.copied_at || c.live.created_at || null) : null,
        work_words: c.work ? 'barn ' + c.work.starts + ', done ~' + c.work.ends +
          (c.work.paid_words ? ', ~' + c.work.paid_words : '') : null }))
    : [];
  return {
    date,
    orders: o ? { n: Number(o.n || 0), unrouted: Number(o.unrouted || 0),
      fee_open: Number(o.fees || 0) ? [{ order_id: o.fee_order }] : [],
      /* The fee flow per far order (null = could not be read: the legacy obligation count above stands). */
      fee_rows: Array.isArray(feeRows) ? feeRows : undefined,
      acks_owed: acks.map((m) => ({ order_id: m.order_id, type: m.type, ack_fee_kind: m.ack_fee ? m.ack_fee.kind : null })),
      unpriced: (unpriced || []).map((u) => ({ order_id: u.order_id, reason: u.reason })),
      referrals_open: (refRows || []).map((x) => ({ order_id: String(x.entity_id).split('|')[0], customer_name: x.customer_name || null,
        driver_name: x.driver_name || null, driver_first: x.driver_name ? String(x.driver_name).replace(/^zz\s+/i, '').split(/\s+/)[0] : null })) } : null,
    staffing: staffingFacts(stored, toAsk),
    routes: r ? { n: Number(r.n || 0), approved: Number(r.approved || 0), stops: Number(r.stops || 0),
      terminal: Number(r.terminal || 0), closed: Number(r.closed || 0), departed: Number(r.departed || 0),
      delivered: Number(r.delivered || 0),
      open_driver: r.open_driver || null, reapprove_open: Number(r.reapprove_open || 0) > 0 } : null,
    texts: { known: Array.isArray(messages), owed: dayBefore.length },
    /* undefined = not read (a fixture); null = could not be read; otherwise the stored packet states. */
    trucks: sentDay ? sentDay.trucks : undefined,
    packet: sentDay ? sentDay.packet : null,
    day_plan: sentDay ? sentDay.day_plan : null,
    phones: phones === null ? null : (phones || []),
    closeout: { unfinished: (unfinished || []).filter((u) => u.route_date === date && needsAPerson(u)).length },
    money: moneyFacts,
    settlement: settlement || null
  };
}

/* ------------------------------------------------------------------ FOLDING UNDER THE CARD
 * The day-level cards for the focus day move under the day card: they are still in the list,
 * tagged, and the badge counts them once. Never folded: anything urgent, a promise at risk, an
 * unfinished stop, a driver who dropped out, and Bray's multi-day money totals. */
export const FOLDABLE = new Set([
  'OBLIGATION_DAY_STAFFING', 'OBLIGATION_DRIVER_OUTREACH', 'CUSTOMER_MESSAGE_DAY_BEFORE',
  'CUSTOMER_TIMES_WAITING', 'OBLIGATION_APPROVE_ROUTE', 'OBLIGATION_REAPPROVE',
  'DRIVER_PHONE_NOT_READY', 'DRIVER_PHONE_BROKEN', 'DRIVER_CLOSEOUT_OPEN', 'OBLIGATION_DAY_REVIEW',
  'OBLIGATION_REFERRER_NOT_DRIVING',
  /* One driver's hours for one day: the day card's own HOURS NEEDED step says it (DP1). */
  'PAY_HOURS_NEEDED'
]);
export const NEVER_FOLD = new Set([
  'PROMISE_AT_RISK', 'STOP_LEFT_UNFINISHED', 'DRIVER_DROPPED_OUT',
  'EMPLOYEE_OWED', 'CASH_WITH_DRIVER', 'HISTORICAL_CLOSEOUT_NEEDED'
]);
const ISO = /\b(\d{4}-\d{2}-\d{2})\b/;

/* Which day a card is about, from what the card already carries. */
export function cardDay(n, { obligationsById = new Map(), viewDate = null } = {}) {
  const t = String(n.type || '');
  if (t === 'OBLIGATION_DAY_STAFFING' || t === 'OBLIGATION_DRIVER_OUTREACH' || t === 'OBLIGATION_DAY_REVIEW') {
    return ISO.test(String(n.entity_id || '')) ? String(n.entity_id) : null;
  }
  if (t === 'OBLIGATION_REFERRER_NOT_DRIVING') {
    const d = String(n.entity_id || '').split('|')[1];
    return ISO.test(String(d || '')) ? d : null;
  }
  if (t === 'OBLIGATION_APPROVE_ROUTE' || t === 'OBLIGATION_REAPPROVE') {
    const o = obligationsById.get(n.obligation_id);
    const m = ISO.exec(String((o && o.summary) || ''));
    return m ? m[1] : null;
  }
  if (t === 'CUSTOMER_MESSAGE_DAY_BEFORE' || t === 'CUSTOMER_TIMES_WAITING') return n.delivery_date || null;
  if (t === 'DRIVER_PHONE_NOT_READY' || t === 'DRIVER_PHONE_BROKEN') return n.for_date || null;
  if (t === 'DRIVER_CLOSEOUT_OPEN') return viewDate;
  if (t === 'PAY_HOURS_NEEDED') return n.work_date || null;
  return null;
}

/* Marks the cards that fold under the day card and returns them. Pure apart from the tag. */
export function foldDayCards(needs, { date, obligations = [], viewDate = null } = {}) {
  if (!date) return [];
  const obligationsById = new Map((obligations || []).map((o) => [o.id, o]));
  const folded = [];
  for (const n of needs) {
    const t = String(n.type || '');
    if (n.urgent || NEVER_FOLD.has(t) || !FOLDABLE.has(t)) continue;
    if (cardDay(n, { obligationsById, viewDate }) !== date) continue;
    n.folded_under = 'DAY_CARD';
    n.cycle_day = date;
    folded.push(n);
  }
  return folded;
}

/* ------------------------------------------------------------------ THE CARD FOR TODAY
 * Every candidate day's facts are read at once (they batch together), the focus is picked, and
 * the other live day becomes one line. `focus` pins the day (tests, and a screen showing one). */
export async function dayCard(db, { today, viewer = null, obligations = [], todayRoutes = null,
                                    messagesDue = null, unfinished = null, viewDate = null,
                                    phones = null, currentGeneration = null, nextDay = null, focus = null } = {}) {
  const tomorrow = addDays(today, 1);
  const running = Array.isArray(todayRoutes) && todayRoutes.some((r) => String(r.status) === 'APPROVED');
  const openPast = [...new Set((obligations || []).filter((o) => o.type === 'DAY_REVIEW' && ISO.test(String(o.entity_id)) &&
    String(o.entity_id) < today).map((o) => String(o.entity_id)))].sort();
  const want = focus ? [focus] : [...new Set([today, tomorrow, openPast[0] || null, nextDay || null].filter(Boolean))];
  const have = (date) => ({
    messagesDue: Array.isArray(messagesDue) ? messagesDue : undefined,
    unfinished: viewDate === today && date <= today && Array.isArray(unfinished) ? unfinished : undefined,
    phones: phones && phones.date === date ? phones.rows : undefined
  });
  const factsList = await Promise.all(want.map((date) =>
    loadDayFacts(db, date, { today, have: have(date), currentGeneration }).catch(() => null)));
  const cycles = new Map();
  want.forEach((date, i) => { if (factsList[i]) cycles.set(date, dayCycle(factsList[i], { viewer, today })); });
  let pick;
  if (focus) pick = { focus, also: null };
  else {
    const tc = cycles.get(tomorrow);
    const todayC = cycles.get(today);
    /* Today needs work when it is booked and the cycle stops before the run itself. */
    const beforeRun = ['ORDERS', 'DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'ROUTES_READY', 'DRIVER_PHONES_READY'];
    const todayNeedsWork = !!(todayC && !todayC.empty && !todayC.terminal && beforeRun.includes(todayC.stage));
    /* A BOOLEAN, NEVER UNDEFINED (DP1). `tc.empty` is only set on an empty day, so this passed
       `undefined` for every booked tomorrow that was not ready — and pickFocus's default
       (`tomorrowReady = true`) turned that into "ready". An unready tomorrow never led. */
    pick = pickFocus({ today, todayRunning: running, todayClosed: !!(todayC && todayC.terminal), todayNeedsWork,
      tomorrowHasDeliveries: !!(tc && !tc.empty),
      tomorrowReady: !!(!tc || tc.stage === 'READY_FOR_TOMORROW' || tc.empty),
      openPastDays: openPast, nextDay });
  }
  /* THE "ALSO:" LINE IS A WAY IN (walkthrough 2026-10-22, finding 6): it named tomorrow's day-before texts and could not
     open them. It carries the other day's own action (or opens that day), so a tap goes where it says. */
  const alsoCycle = pick.also ? cycles.get(pick.also) : null;
  const alsoText = alsoCycle ? alsoLine(alsoCycle) : null;
  const alsoAction = alsoText
    ? (alsoCycle.action ? { ...alsoCycle.action, date: alsoCycle.action.date || pick.also }
      : (alsoCycle.concern && alsoCycle.concern.code === 'DAY_NOT_CLOSED_HISTORICAL'
        ? { act: 'day-review', date: pick.also, label: 'OPEN THE CLOSE-OUT' }
        : (alsoCycle.concern && alsoCycle.concern.code === 'TEXTS_READY'
          ? { act: 'texts-open', date: pick.also, label: 'OPEN THE TEXTS' }
          : { act: 'go-routes', date: pick.also, label: 'OPEN THE DAY' })))
    : null;
  return { cycle: cycles.get(pick.focus) || null, also: alsoText, also_action: alsoAction, focus: pick.focus };
}
