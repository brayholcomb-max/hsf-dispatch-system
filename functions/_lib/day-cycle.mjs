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

export const STAGES = [
  'ORDERS', 'DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'ROUTES_READY',
  'CUSTOMER_TEXTS_SENT', 'DRIVER_PHONES_READY', 'READY_FOR_TOMORROW', 'ROUTES_COMPLETE',
  'MONEY_BACK', 'DRIVERS_PAID', 'DAY_CLOSED'
];

export const STAGE_WORDS = {
  ORDERS: 'ORDERS', DRIVERS_NEEDED: 'DRIVERS', DRIVERS_CONTACTED: 'DRIVERS', DRIVERS_CONFIRMED: 'DRIVERS',
  ROUTES_READY: 'ROUTES', CUSTOMER_TEXTS_SENT: 'CUSTOMER TEXTS', DRIVER_PHONES_READY: 'DRIVER PHONES',
  READY_FOR_TOMORROW: 'READY', ROUTES_COMPLETE: 'ON THE ROAD', MONEY_BACK: 'MONEY',
  DRIVERS_PAID: 'DRIVER PAY', DAY_CLOSED: 'CLOSE THE DAY'
};

/* WHOSE STEP IS IT. Owner decisions (OS1): Lyle asks drivers (D1); money back and driver pay are
   Bray's (D1b); closing the day is Lyle's, and it waits for drivers to be paid (D2). The identities
   are the ones TODAY splits by (task-ownership.mjs): OPERATOR is Lyle, BRAY is Bray. */
export const LYLE = 'OPERATOR', BRAY = 'BRAY';
export const STAGE_OWNER = {
  ORDERS: LYLE, DRIVERS_NEEDED: LYLE, DRIVERS_CONTACTED: LYLE, DRIVERS_CONFIRMED: LYLE,
  ROUTES_READY: LYLE, CUSTOMER_TEXTS_SENT: LYLE, DRIVER_PHONES_READY: LYLE, READY_FOR_TOMORROW: LYLE,
  ROUTES_COMPLETE: LYLE, MONEY_BACK: BRAY, DRIVERS_PAID: BRAY, DAY_CLOSED: LYLE
};
const PERSON = { [LYLE]: 'Lyle', [BRAY]: 'Bray' };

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

function stepOrders(f) {
  const o = f.orders;
  if (!o) return { state: 'UNKNOWN', concern: { code: 'ORDERS_UNKNOWN', count: null, says: 'HSF could not read this day’s orders.' } };
  const fees = o.fee_open || [], acks = o.acks_owed || [], unpriced = o.unpriced || [];
  const n = fees.length + acks.length + unpriced.length;
  if (!n) return { state: 'DONE' };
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
  return { state: 'NOW', concern, action };
}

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
    action: { label: 'REVIEW', act: 'day-review' } };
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
    action: first && first.comp_id
      ? { label: 'PAY ' + up(first.first_name), act: 'pay-person', id: first.comp_id }
      : { label: 'OPEN THE DAY', act: 'day-review' } };
}

function stepClose(f, rel) {
  if (rel.future) return { state: 'LATER' };
  if (f.settlement && f.settlement.completed_at) return { state: 'DONE' };
  const m = f.money;
  return { state: 'NOW', concern: { code: 'CLOSE_THE_DAY', count: null, head: 'CLOSE THE DAY',
    says: (m && m.words && m.words.close) || 'Money back. Drivers paid.' },
    action: { label: 'CONFIRM', act: 'day-review' } };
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

  const [needed, contacted, confirmed] = stepsDrivers(f);
  const orders = stepOrders(f), routes = stepRoutes(f), texts = stepTexts(f, rel), phones = stepPhones(f, rel);
  const before = [needed, contacted, confirmed, routes, texts, phones];
  const ready = before.every((s) => DONE_LIKE.has(s.state))
    ? { state: rel.future ? 'DONE' : 'NOT_NEEDED' }
    : { state: before.some((s) => s.state === 'UNKNOWN') ? 'UNKNOWN' : 'LATER' };
  const computed = {
    ORDERS: orders, DRIVERS_NEEDED: needed, DRIVERS_CONTACTED: contacted, DRIVERS_CONFIRMED: confirmed,
    ROUTES_READY: routes, CUSTOMER_TEXTS_SENT: texts, DRIVER_PHONES_READY: phones, READY_FOR_TOMORROW: ready,
    ROUTES_COMPLETE: stepRun(f, rel), MONEY_BACK: stepMoney(f, rel), DRIVERS_PAID: stepPay(f, rel),
    DAY_CLOSED: stepClose(f, rel)
  };
  /* Once the day has run, the pre-run steps are history: a past day is judged from the run on. */
  if (rel.past || rel.departed) {
    for (const k of ['DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'CUSTOMER_TEXTS_SENT', 'DRIVER_PHONES_READY', 'READY_FOR_TOMORROW']) {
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
    const sentinel = { state: 'NOW', concern: { code: 'DELIVERIES_NOT_PLANNED', count: unrouted,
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
        head: rel.isTomorrow ? 'READY FOR TOMORROW' : 'READY FOR ' + short(date),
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
    if (action.act !== 'distance-open') action = null;
  }
  if (waitingOn) {
    concern.says = 'Waiting on ' + PERSON[waitingOn] + ': ' + (concern.says || concern.head);
  }
  return {
    ...base, stage,
    /* A card about a past day never wears a present-tense stage word (operator-p0-operability-1). */
    stage_words: concern.code === 'DAY_NOT_CLOSED_HISTORICAL' ? 'PAST DAY' : STAGE_WORDS[stage],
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

  const [o, r, unpriced, view, phones, unfinished, moneyFacts, settlement, messages, stored] = await Promise.all([
    ordersP, routesP, unpricedP, staffingP, phonesP, unfinishedP, moneyP, settledP, messagesP, storedP]);

  const acks = Array.isArray(messages) ? messages.filter((m) => m.kind === 'ACKNOWLEDGMENT' && m.delivery_date === date && m.due_status !== 'SENT') : [];
  const dayBefore = Array.isArray(messages) ? messages.filter((m) => /^DAY_BEFORE/.test(String(m.kind || '')) &&
    m.delivery_date === date && m.due_status !== 'SENT') : [];
  /* WHO THIS DAY IS WAITING ON, in three plain states: somebody the plan needs and nobody has
     asked (TO_ASK), somebody asked with no answer (WAITING), somebody who answered anything but
     yes (ANSWERED). A yes is not listed: it becomes a confirmed driver and a new staffing answer. */
  const askState = (c) => {
    const liveOffer = c.live && c.live.kind === 'WORK_OFFER';
    if (c.status === 'WORK_CONFIRMED' || c.status === 'ASSIGNED') return null;
    if (c.status === 'WORK_OFFERED' || (c.status === 'ASKED' && liveOffer)) return 'WAITING';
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
      acks_owed: acks.map((m) => ({ order_id: m.order_id, type: m.type })),
      unpriced: (unpriced || []).map((u) => ({ order_id: u.order_id, reason: u.reason })) } : null,
    staffing: staffingFacts(stored, toAsk),
    routes: r ? { n: Number(r.n || 0), approved: Number(r.approved || 0), stops: Number(r.stops || 0),
      terminal: Number(r.terminal || 0), closed: Number(r.closed || 0), departed: Number(r.departed || 0),
      delivered: Number(r.delivered || 0),
      open_driver: r.open_driver || null, reapprove_open: Number(r.reapprove_open || 0) > 0 } : null,
    texts: { known: Array.isArray(messages), owed: dayBefore.length },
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
  return { cycle: cycles.get(pick.focus) || null, also: pick.also ? alsoLine(cycles.get(pick.also)) : null, focus: pick.focus };
}
