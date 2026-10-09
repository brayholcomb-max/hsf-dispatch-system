/* WHAT DO I DO NOW? (5.0H.78)
 *
 * HSF knows a great many facts about Saturday. The owner should not have to
 * assemble them. The stage machine in `today.js` already answers "where is this
 * day in its life" — planned, sent, running, done. It does not answer the
 * question a person actually has on Thursday evening, which is narrower and
 * more useful:
 *
 *   IS THERE ANYTHING STOPPING SATURDAY, AND WHAT IS THE ONE THING I DO NEXT?
 *
 * Right now the honest answer for 12 September is "confirm Alton can work
 * until 5:22", and nothing on any screen says so. The plan is ready, the day
 * is nine and a half hours long, and the driver said yes to a question that
 * never mentioned an end time.
 *
 * ONE PRIMARY ACTION, AND ONLY FACTS A PERSON MUST SUPPLY. Anything HSF can
 * work out, HSF works out. A checklist that asks somebody to confirm what the
 * database already knows is theatre, and it trains people to tick without
 * reading.
 *
 * BLOCKER VS WARNING IS A REAL DISTINCTION. A blocker means Saturday cannot
 * safely happen. A warning means it can, and something is worth knowing. An
 * unobserved truck capacity with 25% headroom on every load is a warning. A
 * driver who has to be home two hours before the route ends is a blocker.
 * Turning every imperfection into a blocker is how a go/no-go becomes noise.
 */
import { effectiveWindow } from './effective-window.mjs';
import { feeAmountWords } from './long-distance.mjs';

/* How long after the modeled finish a driver is asked to be free. A route that
   ends at 5:22 is a route somebody should expect to be out until about half
   past — estimates move, and asking about the exact minute invites a yes that
   was never true. */
const CONFIRM_BUFFER_MINUTES = 10;

/* A day long enough that nobody should be assumed to be free for it. A five
   hour Saturday does not need a conversation; a nine hour one does. */
export const LONG_DAY_MINUTES = 7 * 60;

const hhmm = (mins) => {
  if (!Number.isFinite(mins)) return null;
  const h = Math.floor(mins / 60), m = Math.round(mins % 60);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + ':' + String(m).padStart(2, '0') + ' ' + ampm;
};
const parseClock = (s) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/* The modeled finish, as a minute of the day, from whatever the plan reports. */
function finishMinutes(assignment) {
  if (!assignment) return null;
  const t = String(assignment.finishes || '');
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(t.trim());
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/PM/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}

/* ---------------------------------------------------------------------------
   THE ANSWER
   --------------------------------------------------------------------------- */
/* The same minute as "17:42", the shape an availability end time is stored in,
   so the answer to the question can be recorded as the time it asked about. */
const hhmm24 = (mins) => Number.isFinite(mins)
  ? String(Math.floor(mins / 60) % 24).padStart(2, '0') + ':' + String(Math.round(mins % 60)).padStart(2, '0')
  : null;

/* THE CUSTOMER TEXTS, SAID ON THE DAY BEFORE WHATEVER STAGE THE PLAN IS AT (CUSTOMER PROMISE 2).

   Friday owes Saturday's customers a general time. Before this, the card was silent about them
   until the route was approved: on 2026-09-25 production showed "4 deliveries, 1 driver ready"
   and nothing else, with four customers who would be owed a text that evening. HSF must not
   promise a window before the plan exists, and it must not make Lyle remember the texts either.
   So on the day before, every answer carries one line: waiting on the plan, ready, or sent. The
   texts become ready the moment the plan is approved, because they are derived, never scheduled. */
export function preflightFrom(args = {}) {
  const out = preflightCore(args);
  if (!args.isDayBefore || !out || !out.deliveries) return out;
  const known = args.textsOwed !== null && args.textsOwed !== undefined &&
    Number.isFinite(Number(args.textsOwed));
  const ready = known ? Number(args.textsOwed) : 0;
  const total = Number(out.deliveries || 0);
  const approved = Number(args.approvedRoutes || 0), routesN = Number(args.routes || 0);
  const sent = routesN > 0 && approved >= routesN;
  let cm;
  if (!sent) {
    const waiting = Math.max(0, total - ready);
    cm = { state: 'WAITING_ON_PLAN', waiting, ready,
      says: waiting + ' customer ' + (waiting === 1 ? 'text is' : 'texts are') +
        ' waiting on Saturday\u2019s plan. They are ready the moment it is sent.' };
  } else if (ready > 0) {
    cm = { state: 'READY', ready, waiting: 0,
      says: ready + ' customer ' + (ready === 1 ? 'text is' : 'texts are') + ' ready to send.' };
  } else if (known) {
    cm = { state: 'SENT', ready: 0, waiting: 0, says: 'Every customer has their day-before text.' };
  } else {
    cm = { state: 'UNKNOWN', says: 'Check TODAY for the customer texts.' };
  }
  /* READY, BUT SOME NEED A DECISION FIRST: said on the texts step itself, so the count Lyle acts
     on is the count he can actually send. */
  const decide = Number(args.textsNeedDecision || 0);
  if (decide > 0) cm = { ...cm, needs_decision: decide };
  const res = { ...out, customer_messages: cm };
  if (decide > 0 && Array.isArray(out.things)) {
    res.things = out.things.map((t) => t.code !== 'CUSTOMER_TEXTS' ? t : { ...t,
      says: t.says + ' ' + decide + (decide === 1 ? ' needs' : ' need') +
        ' a decision first: HSF could not give ' + (decide === 1 ? 'that customer' : 'those customers') +
        ' an honest time.' });
    if (res.things[0] && res.things[0].code === 'CUSTOMER_TEXTS' && out.detail === out.things[0].says) {
      res.detail = res.things[0].says;
    }
  }
  /* Said in the detail too while the plan is not sent, so the one sentence Lyle reads carries it. */
  if (cm.state === 'WAITING_ON_PLAN' && cm.waiting) {
    res.detail = (out.detail ? out.detail + ' ' : '') + cm.says;
  }
  return res;
}

/* ONE STAFFING ANSWER (ST1). The preflight never works out "who can take it" for itself: that is the
   stored answer of staffingDecision(), the same one TODAY's staffing card and Bray's outreach card read.
   What the preflight does is check its own plan against it, and say so when they disagree. Pure. */
export function staffingCheck(staffing, plan, date) {
  const sd = staffing && staffing.decision ? staffing.decision : null;
  if (!sd) return { decision: null, fresh: false, updating: !!staffing, diverged: false, ask_action: null };
  const fresh = !!staffing.fresh;
  const planLeft = ((plan && plan.unassigned) || []).map((u) => u.order_id).filter(Boolean).sort();
  const truthLeft = Array.isArray(sd.uncovered) ? sd.uncovered.slice().sort() : null;
  /* Only comparable when no truck in the staffing answer is an estimate: the preflight plans real trucks. */
  const comparable = fresh && sd.base && Number(sd.base.estimated_trucks || 0) === 0;
  let diverged = false, why = null;
  if (comparable) {
    if (sd.state === 'REQUIRED' && truthLeft && JSON.stringify(truthLeft) !== JSON.stringify(planLeft)) {
      diverged = true; why = 'DIFFERENT_DELIVERIES_LEFT';
    } else if (sd.state !== 'REQUIRED' && planLeft.length) {
      diverged = true; why = 'PLAN_LEFT_DELIVERIES_STAFFING_DID_NOT';
    } else if (sd.state === 'REQUIRED' && !planLeft.length && truthLeft && truthLeft.length) {
      diverged = true; why = 'STAFFING_LEFT_DELIVERIES_PLAN_DID_NOT';
    }
  }
  const firstAsk = (sd.ask || [])[0] || null;
  const firstName = firstAsk ? String(firstAsk.name || '').split(' ')[0] : null;
  /* ONLY A SWAP KEEPS EVERY PROMISE (OS1 review S2): the action is Lyle's keep-or-release decision,
     not "ask the swap-in", because asking him changes nothing until somebody decides who stays. */
  const keepOrRelease = sd.mode === 'KEEP_OR_RELEASE';
  return { decision: sd, fresh, updating: !fresh, diverged, why, keep_or_release: keepOrRelease,
    ask_ids: (sd.ask || []).map((a) => a.driver_id),
    ask_action: fresh && sd.state === 'REQUIRED' && keepOrRelease
      ? { label: 'DECIDE', act: 'outreach-open', date }
      : (fresh && sd.state === 'REQUIRED' && firstAsk
        ? { label: 'ASK ' + String(firstName || 'A DRIVER').toUpperCase(), act: 'outreach-open', id: firstAsk.driver_id, date }
        : null) };
}

/* The send's own blockers that TODAY does not already say in its own words (Q3 S4). */
const SAID_ALREADY = { LONG_DISTANCE_PRICE_REQUIRED: ['LONG_DISTANCE_PRICE_REQUIRED'], ORDER_NOT_PRICED: ['ORDER_NOT_PRICED'],
  INCOMPLETE_DAY: ['UNASSIGNED'], TIME_COMMITMENT_CONFLICT: ['CUSTOMER_TIME_NOT_KEPT', 'WINDOW_VIOLATION'] };
/* FIXES that work from TODAY itself; any other opens the day's review, where the send bar has it. */
const TODAY_SAFE_FIX = ['distance-open', 'order-edit', 'fix-truck', 'open-training'];

function preflightCore({ date, orders, sales, makeGoods, availableDrivers,
                         plan, routes, approvedRoutes, availabilityRows,
                         phoneExceptions, textsOwed, staffing = null,
                         unpriced = [], windowConflicts = [], distance = null, sendCheck = null } = {}) {
  const blockers = [], warnings = [];
  const st = staffingCheck(staffing, plan, date);
  const assignments = (plan && plan.assignments) || [];
  const a = assignments[0] || null;
  const paidMinutes = assignments.reduce((n, x) => n + Number(x.paid_minutes || 0), 0);
  const endMin = finishMinutes(a);
  const unassigned = ((plan && plan.unassigned) || []).length;
  const violations = ((plan && plan.violations) || []).length;

  const shape = {
    date,
    deliveries: Number(orders || 0),
    sales: Number(sales || 0),
    make_goods: Number(makeGoods || 0),
    drivers_available: Number(availableDrivers || 0),
    /* Deliveries nobody has sized or priced yet. Counted apart from "paid" so a $0 that is
       really "not priced" never reads as free (Saturday hotfix). */
    not_priced: (unpriced || []).length,
    /* THE DRIVE (OS1): orders whose long-distance fee is not settled, and orders nobody could
       measure. Null when it could not be read, never "none". */
    distance: distance ? { to_price: (distance.to_price || []).length,
      not_measured: (distance.not_measured || []).length } : null,
    paid_minutes: paidMinutes || null,
    starts_at: a ? a.starts_at_barn : null,
    finishes_at: a ? a.finishes : null,
    loads: a ? Number(a.loads || 0) : null,
    reloads: a ? Number(a.reloads || 0) : null,
    /* The staffing line is the stored answer's, never a count of YES rows (ST1). */
    staffing: st.decision ? { state: st.decision.state, required_more: st.decision.required_more,
      mode: st.decision.mode || null, headline: (st.decision.words || {}).headline || null,
      detail: (st.decision.words || {}).detail || null, ask: st.ask_ids,
      fresh: st.fresh, updating: st.updating, diverged: st.diverged } : null
  };
  /* AN ODD HOUR, KEPT AS ENTERED AND ASKED ABOUT (ST1; memory rule: never assume entered hours are
     mistakes). The staffing answer names it; the preflight says it to Bray, never "fixes" it. */
  for (const f of ((st.decision && st.decision.hours_flags) || [])) {
    warnings.push({ code: 'DRIVER_HOURS_TO_CHECK', driver_id: f.driver_id, flag: f.flag, says: f.says, owner: 'BRAY' });
  }
  if (st.diverged) {
    warnings.push({ code: 'STAFFING_TRUTH_DIVERGED', why: st.why,
      says: 'The staffing answer and this plan disagree about who can be covered. Staffing is being worked out again.' });
  }

  /* One delivery is not "1 deliveries". */
  const deliveries = (n) => n + (n === 1 ? ' delivery' : ' deliveries');
  const answer = (state, headline, detail, action) =>
    ({ ...shape, state, headline, detail, primary_action: action || null,
       blockers, warnings });

  /* ---- THE DRIVE, SAID DAYS EARLY (OS1, plan E R8) ------------------------------------------
     An unsettled long-distance fee used to appear first as a refusal at Review & Send on Friday.
     It is a blocker from the moment the order is on this day, whatever else the day still needs,
     with the one decision named. "Not measured" is a concern and never a blocker: the map being
     off must not stop a Saturday. */
  const toPrice = (distance && distance.to_price) || [];
  if (toPrice.length) {
    const f = toPrice[0];
    const who = f.customer_name || 'A customer';
    const says = toPrice.length === 1
      ? (f.state === 'NEEDS_REVIEW'
          ? who + '\u2019s address could not be routed, so the drive cannot be treated as local.'
          : who + ' is ' + (f.road_minutes ? f.road_minutes + ' minutes' : 'a long way') +
            ' from the barn and the drive is not priced yet.' +
            (f.proposed_fee_cents ? ' LONG-DISTANCE FEE: ' + feeAmountWords(f.proposed_fee_cents) +
              ' (suggested, not agreed yet).' : ''))
      : toPrice.length + ' deliveries are outside the normal area and the drive is not priced yet.';
    blockers.push({ code: 'LONG_DISTANCE_PRICE_REQUIRED', count: toPrice.length,
      order_ids: toPrice.map((x) => x.order_id), says,
      do_this: 'Send the fee, change it, or waive it with a reason.' });
  }
  const notMeasured = (distance && distance.not_measured) || [];
  if (notMeasured.length) {
    warnings.push({ code: 'DISTANCE_NOT_MEASURED', count: notMeasured.length,
      order_ids: notMeasured.map((x) => x.order_id),
      says: (notMeasured.length === 1
        ? (notMeasured[0].customer_name || 'One address') + ' is not measured for distance yet'
        : notMeasured.length + ' addresses are not measured for distance yet') +
        (notMeasured.every((x) => x.state === 'UNCHECKED') ? ': the map is not answering' : '') +
        '. Nothing is blocked; do not assume ' + (notMeasured.length === 1 ? 'it is' : 'they are') +
        ' close to the barn.' });
  }

  /* ---- nothing to do ---- */
  if (!shape.deliveries) {
    return answer('NOTHING_BOOKED', 'No deliveries are booked for this Saturday yet.',
      null, null);
  }

  /* ---- nobody can drive ---- */
  if (!shape.drivers_available) {
    blockers.push({ code: 'NO_DRIVER', says: 'Nobody has said they can drive.' });
    return answer('NEEDS_A_DRIVER',
      deliveries(shape.deliveries) + ' and nobody has said they can drive.',
      'Ask the drivers who is free, and record what they say.',
      { label: "ASK WHO'S DRIVING", act: 'go-availability' });
  }

  /* ---- no plan yet ---- */
  if (!a) {
    return answer('NEEDS_A_PLAN',
      deliveries(shape.deliveries) + ', ' + shape.drivers_available +
        (shape.drivers_available === 1 ? ' driver' : ' drivers') + ' ready.',
      'Work out who takes which customers.',
      { label: 'PLAN SATURDAY', act: 'go-routes' });
  }

  /* ---- the plan does not fit its own promises ---- */
  if (unassigned) {
    blockers.push({ code: 'UNASSIGNED',
      says: unassigned + (unassigned === 1 ? ' delivery has' : ' deliveries have') +
            ' nobody to take ' + (unassigned === 1 ? 'it' : 'them') + '.' });
  }
  /* SATURDAY HOTFIX (2026-09-16). Two facts the plan cannot see for itself. Each is a
     blocker, because either one sends a driver out with something wrong: a stop with nothing
     to collect from a paying customer, or a customer met outside the time they asked for. */
  const np = (unpriced || []).length;
  if (np) {
    blockers.push({ code: 'ORDER_NOT_PRICED', count: np, order_ids: unpriced.map((u) => u.order_id),
      says: np === 1 ? unpriced[0].says
        : np + ' deliveries have no price or size yet, so the driver would not know what to load or collect.' +
          /* PLANNING QUANTITY NEEDED, said even when there are several (sat-casey). */
          (unpriced.some((u) => u.reason === 'CUSTOM_NEEDS_PIECES')
            ? ' PLANNING QUANTITY NEEDED: a fill-my-space order needs an estimated piece count.' : ''),
      do_this: unpriced[0].do_this });
  }
  const wc = (windowConflicts || []).length;
  if (wc) {
    blockers.push({ code: 'CUSTOMER_TIME_NOT_KEPT', count: wc, order_ids: windowConflicts.map((w) => w.order_id),
      says: wc === 1 ? windowConflicts[0].says
        : wc + ' customers would be reached outside the time they asked for.',
      do_this: windowConflicts[0].do_this });
  }
  if (violations) {
    blockers.push({ code: 'WINDOW_VIOLATION',
      says: violations + ' customer ' + (violations === 1 ? 'promise' : 'promises') +
            ' cannot be kept by this plan.' });
  }
  /* ONE VALIDATOR (Q3 S4). TODAY used to say "look over the stop order, then approve and send it"
     while the approval would refuse the plan for a reason this card never checked (a truck size, a
     promise packed past its time, a time already passed). The approval's own check, run on this
     plan, is folded in: whatever TODAY does not already say, it now says, with the same FIX. */
  const approvalSays = [];
  if (sendCheck && Array.isArray(sendCheck.blockers)) {
    for (const b of sendCheck.blockers) {
      const same = SAID_ALREADY[b.code] || [];
      if (same.some((c) => blockers.some((x) => x.code === c))) continue;
      approvalSays.push(b);
      /* The card's own button opens the plan, where PLAN FROM NOW is; say that, not "tap PLAN FROM NOW" here. */
      blockers.push({ code: 'SEND_CHECK', kind: b.code,
        says: b.code === 'PAST_TIMES' && b.what_base
          ? b.what_base + ' Open the plan, then tap PLAN FROM NOW to make a new plan that starts now.' : b.what,
        order_ids: b.order_id ? [b.order_id] : [], driver_id: b.driver_id || null,
        fix: b.fix && TODAY_SAFE_FIX.includes(b.fix.act)
          ? { label: b.fix.label, act: b.fix.act, id: b.fix.id || null, date }
          : { label: 'OPEN SATURDAY TO FIX', act: 'go-review', date } });
    }
  }
  shape.send_check = sendCheck ? { ready: !!sendCheck.ok && !blockers.length, count: (sendCheck.blockers || []).length } : null;

  /* ---- THE ONE THAT MATTERS THIS WEEK ----------------------------------
     A driver said yes to "can you work Saturday". Nobody asked "until when",
     and the plan runs to half past five. Saying READY here would be HSF
     assuming an answer on a teenager's behalf. */
  const byDriver = new Map();
  for (const r of (availabilityRows || [])) byDriver.set(r.driver_id, r);
  const unconfirmed = [];
  for (const asn of assignments) {
    const av = byDriver.get(asn.driver_id);
    const end = av ? parseClock(av.estimated_end) : null;
    /* ST1: the limit the planner keeps, from the one reader of a driver's hours (a hard tick, an
       accepted offer or an end a person entered — the last two with the grace). */
    const win = av ? effectiveWindow(av) : null;
    const hardEnd = win && win.end_is_hard ? win.end_min : null;
    const finish = finishMinutes(asn);
    /* AN ANSWER THAT COVERS THE ROUTE IS AN ANSWER (5.0H.79G). "He can work the
       whole day" is recorded as his expected end at the route's finish plus the
       buffer this question asks about — an estimate, never a limit. Only a hard
       end counted before, so that answer could be given and never be heard, and
       TODAY went on asking the question Lyle had just answered. */
    const covered = end !== null && finish !== null && end >= finish;
    if (hardEnd !== null && finish !== null && finish > hardEnd) {
      blockers.push({ code: 'PAST_HARD_END', driver_id: asn.driver_id,
        driver_name: asn.driver_name,
        says: (asn.driver_name || 'The driver') + ' has to be done by ' +
              hhmm(hardEnd) + ' and this route runs to ' + asn.finishes + '.',
        over_by_minutes: finish - hardEnd });
    } else if (hardEnd === null && finish !== null && paidMinutes >= LONG_DAY_MINUTES && !covered) {
      unconfirmed.push({ driver_id: asn.driver_id, driver_name: asn.driver_name,
        finishes: asn.finishes, confirm_by: hhmm(finish + CONFIRM_BUFFER_MINUTES),
        until: hhmm24(finish + CONFIRM_BUFFER_MINUTES) });
    }
  }

  if (blockers.some((b) => b.code === 'PAST_HARD_END')) {
    const b = blockers.find((x) => x.code === 'PAST_HARD_END');
    return answer('DOES_NOT_FIT',
      'This route does not fit ' + (b.driver_name || 'the driver') + "'s day.",
      b.says + ' Someone else has to take part of it, or it moves.',
      { label: 'SEE WHAT WOULD FIX IT', act: 'go-contingency' });
  }

  /* An unanswered hours question is still the first thing said (5.0H.78): it is
     answered below, as the first of the things Saturday needs. */
  if (!unconfirmed.length && blockers.length) {
    /* A CUSTOMER NOBODY CAN TAKE IS A STAFFING QUESTION, NOT A ROUTING ONE
       (5.0H.78).

       This sent Lyle to the routes screen, where he would look at a plan that
       is already the best plan available for the people who said yes, and find
       nothing to change. The thing that would actually fix it is a phone call,
       and HSF can now work out whose. */
    if (blockers[0].code === 'UNASSIGNED') {
      /* ONE STAFFING ANSWER (ST1): when the stored answer says a driver is needed, the action is to ask
         the person it names — the same person Bray's outreach card names. */
      if (st.ask_action) {
        const n = Number(st.decision.required_more) || 0;
        /* KEEP_OR_RELEASE is decide()'s mode for "only a swap keeps every promise" (OS1 review S2).
           Matching only REPLACE said "one more driver" for it. */
        return answer('NEEDS_A_DRIVER',
          st.keep_or_release ? 'Saturday needs a decision: keep a confirmed driver, or ask a different one instead.'
            : 'Saturday needs ' + (st.decision.mode === 'REPLACE' ? 'a different driver.'
              : (n > 1 ? n + ' more drivers.' : 'one more driver.')),
          blockers[0].says + ' ' + ((st.decision.words || {}).detail || ''),
          st.ask_action);
      }
      return answer('BLOCKED', 'Saturday cannot be sent yet.',
        blockers[0].says + ' Nobody who said yes has room for it.' +
          (st.updating && st.decision ? ' Staffing is updating.' : ''),
        { label: 'SEE WHO COULD TAKE IT', act: 'go-contingency' });
    }
    const first = blockers[0];
    const also = blockers.length > 1 ? ' (' + (blockers.length - 1) + ' more to sort out.)' : '';
    if (first.code === 'LONG_DISTANCE_PRICE_REQUIRED') {
      return answer('BLOCKED', 'Saturday cannot be sent yet.',
        first.says + ' ' + first.do_this + also,
        { label: 'PRICE THE DRIVE', act: 'distance-open', id: first.order_ids[0], date });
    }
    if (first.code === 'ORDER_NOT_PRICED' || first.code === 'CUSTOMER_TIME_NOT_KEPT') {
      return answer('BLOCKED', 'Saturday cannot be sent yet.',
        first.says + ' ' + first.do_this + also,
        { label: 'OPEN THE ORDER', act: 'order-edit', id: first.order_ids[0], date });
    }
    if (first.code === 'SEND_CHECK') {
      return answer('BLOCKED', 'Saturday cannot be sent yet.', first.says + also, first.fix);
    }
    return answer('BLOCKED', 'Saturday cannot be sent yet.',
      first.says + also, { label: 'OPEN SATURDAY', act: 'go-routes' });
  }

  /* ---- warnings, which never stop a Saturday ---- */
  if (a.capacity_evidence && a.capacity_evidence !== 'OBSERVED') {
    const tightest = ((a.load_segments || []).reduce(
      (worst, s) => (worst === null || Number(s.capacity_remaining) < worst)
        ? Number(s.capacity_remaining) : worst, null));
    warnings.push({ code: 'CAPACITY_UNOBSERVED',
      says: 'The truck size is an estimate, not something anybody has measured.' +
        (tightest !== null
          ? ' The fullest load still has about ' + (Math.round(tightest * 100) / 100) +
            ' of a Junior spare.' : '') });
  }
  for (const p of (phoneExceptions || [])) {
    warnings.push({ code: 'DRIVER_APP', says: p.headline, owner: 'BRAY' });
  }

  const approved = Number(approvedRoutes || 0), total = Number(routes || 0);
  const sent = total > 0 && approved >= total;
  const textsKnown = textsOwed !== null && textsOwed !== undefined &&
    Number.isFinite(Number(textsOwed));
  const owed = textsKnown ? Number(textsOwed) : 0;
  const dayLine = deliveries(shape.deliveries) + ' · ' + shape.sales + ' paid' +
    (shape.make_goods ? ' and ' + shape.make_goods + ' make-good' : '') +
    (shape.not_priced ? ' · ' + shape.not_priced + ' not priced yet' : '') +
    ' · ' + shape.starts_at + ' to ' + shape.finishes_at + '.';

  /* SATURDAY NEEDS N THINGS, OR SATURDAY IS READY TONIGHT (5.0H.79G).
   *
   * The owner's requirement for Friday is "all routes planned today", and the
   * card used to stop at "sent" — silent about the four customers still owed a
   * time tonight, and claiming the route was "on the driver's phone", which is
   * the phone's fact to report, not the server's. So Friday is a short list of
   * the things a person still has to do, in the order they have to happen, and
   * it ends in one sentence only when the list is empty. One button: the first
   * thing. The rest are said, not buttoned. */
  const things = [];
  if (unconfirmed.length) {
    const u = unconfirmed[0];
    things.push({ code: 'DRIVER_HOURS',
      says: 'Check ' + (u.driver_name || 'the driver') + ' can work until about ' +
        u.confirm_by + '. He said yes to Saturday, not to a nine hour one.',
      action: { label: 'RECORD HIS ANSWER', act: 'driver-hours', id: u.driver_id,
                until: u.until } });
    /* A BLOCKER IS NEVER HIDDEN BEHIND A QUESTION (5.0H.83). With an hours
       question open, the early BLOCKED return above is skipped, and a customer
       nobody could take used to vanish from the count: "Saturday needs 2
       things" while three stood between Lyle and a sendable day. Each true
       blocker is one of the things, said after the question it waits on. */
    for (const b of blockers) {
      things.push({ code: b.code, says: b.says, blocker: true,
        action: b.code === 'UNASSIGNED'
          ? (st.ask_action || { label: 'SEE WHO COULD TAKE IT', act: 'go-contingency' })
          : b.code === 'LONG_DISTANCE_PRICE_REQUIRED'
            ? { label: 'PRICE THE DRIVE', act: 'distance-open', id: b.order_ids[0], date }
            : (b.code === 'SEND_CHECK' ? b.fix : { label: 'OPEN SATURDAY', act: 'go-routes', date }) });
    }
  }
  if (!sent) {
    things.push({ code: 'SEND_ROUTE',
      says: 'Look over the stop order, then approve and send it.',
      action: { label: 'REVIEW & SEND SATURDAY', act: 'go-routes', date } });
  } else if (owed > 0) {
    things.push({ code: 'CUSTOMER_TEXTS',
      says: 'Send the ' + owed + ' customer ' + (owed === 1 ? 'text' : 'texts') +
        '. Each gives a general time and says a more precise time comes tomorrow.',
      action: { label: 'SEND THE TEXTS', act: 'texts-open', date } });
  }

  if (things.length) {
    const n = things.length;
    const state = unconfirmed.length ? 'NEEDS_DRIVER_CONFIRMATION'
      : (!sent ? 'READY_TO_SEND' : 'NEEDS_TEXTS');
    return { ...answer(state, 'Saturday needs ' + n + (n === 1 ? ' thing.' : ' things.'),
      state === 'READY_TO_SEND' ? dayLine + ' ' + things[0].says : things[0].says,
      things[0].action), things };
  }

  /* NOTHING LEFT FOR TONIGHT. "Sent", never "on his phone": whether the phone
     has it is the phone's to say, and TODAY says so separately when it has not.
     A texts count that could not be read is not "none owed". */
  if (!textsKnown) {
    return answer('SENT', 'Saturday is sent to the driver.',
      dayLine + ' Check TODAY for the customer texts.',
      { label: 'SEE SATURDAY', act: 'go-routes', date });
  }
  return { ...answer('SENT', 'Saturday is ready tonight.', 'Sent to the driver. ' + dayLine,
    { label: 'SEE SATURDAY', act: 'go-routes', date }), things };
}
