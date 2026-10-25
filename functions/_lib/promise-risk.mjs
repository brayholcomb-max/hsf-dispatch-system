/* IS A CUSTOMER'S PROMISE GETTING TIGHT? (OCP1, 2026-09-22)
 *
 * WHAT IS MEASURED DEPENDS ON WHAT WAS PROMISED (promise-arrival-1, production Sat 2026-10-24 6:39 AM). Two kinds of
 * promise reach this file, and they are not the same promise:
 *
 *   ARRIVAL   the window in the day-before text. Every one of those texts says "Lowell will be your driver, arriving
 *             between 1:00 and 3:30 PM" (day-before-style-1): the customer was told when the truck ARRIVES, so the
 *             forecast ARRIVAL is what keeps or breaks it. Measuring the forecast finish against it buzzed Lyle URGENT
 *             "Brett: projected to miss the promised window by 24 min" for a driver forecast to arrive 3:44 inside
 *             1:45-4:15 (a 55-minute stack finishing 4:39), and "Brandi ... 4 min to spare" for one arriving 2:56
 *             inside 1:00-3:30. Both promises were being kept. (dayBeforePromiseSlack below.)
 *   FINISH    a done-by promise: the customer's own window on the order (`time_commitment`, "Not after = the LATEST the
 *             delivery may be FINISHED", delivery-window.mjs, the rule the planner and the approval preflight hold), and
 *             the texted "we will be there before it" for a customer with something on after the window (appointmentGap).
 *             Only these keep finish semantics.
 *
 * Every result says which it measured (`measures`), and the card and push words say "arrive" or "finish" from it.
 * The thresholds below are the same for both: the owner's one policy, not a second one for arrivals.
 *
 * THE FINISH MEASURE. For a done-by promise, CLOSE SLACK:
 *
 *     close slack  =  the promise's window end  −  the forecast time the delivery is FINISHED
 *
 * Finished, not arrived: the window's end is the latest the delivery may be COMPLETE (the planner,
 * the approval preflight and the live projection all hold that rule — `promiseRisk` in
 * reprediction.mjs, "service-contained"). The window's START is only the earliest ARRIVAL: a driver
 * ahead of the plan waits at the kerb, as the planner already makes them, so an early forecast is
 * never a risk and never a reason to text anybody.
 *
 * THE INPUTS ARE ONLY PROMISE TRUTH. The approved customer promise (`orders.time_commitment`, read
 * through `commitmentInterval` — the one reader of a promise) and the live forecast (`reproject`).
 * What a customer was last told is not read here and must never be: P2R removed it from execution,
 * and a risk measured against a text message is a risk measured against the wrong thing.
 *
 * THE LEVELS ARE OPERATING THRESHOLDS, NOT STATISTICS. The owner's starting policy, kept here and
 * nowhere else so the evidence of a few Saturdays can move them in one edit.
 */
import { commitmentInterval } from './commitments.mjs';
import { clockWords } from './delivery-window.mjs';
import { senderPhrase } from './sender-identity.mjs';
import { customerSalutation, LAST_NAME_NEEDED, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';
import { appointmentGap } from './day-before.mjs';

/* WHAT A SLACK WAS MEASURED FROM (promise-arrival-1). */
export const MEASURES = Object.freeze({ ARRIVAL: 'ARRIVAL', FINISH: 'FINISH' });

export const PROMISE_POLICY = Object.freeze({
  ATTENTION_AT_MIN: 30,     // ≤ 30 minutes of slack: Lyle should see it
  PUSH_AT_MIN: 20,          // ≤ 20: worth interrupting him
  URGENT_AT_MIN: 5,         // ≤ 5: about to go
  /* < 0 is a PROJECTED MISS. A miss by a few minutes is watched briefly — a stop finishing four
     minutes late usually does not warrant a text. Past this, HSF prepares one. */
  CUSTOMER_UPDATE_OVER_MIN: 5,
  /* A level eases only once the slack is this much better than the line it crossed, so a
     forecast wobbling 19 → 21 → 19 → 22 stays one state and buzzes nobody twice. */
  HYSTERESIS_MIN: 5
});

/* Worst last. The rank is the only thing the code compares. */
export const LEVELS = ['NORMAL', 'ATTENTION', 'PUSH', 'URGENT', 'MISS'];
const RANK = Object.fromEntries(LEVELS.map((l, i) => [l, i]));
export const rankOf = (level) => (RANK[level] === undefined ? 0 : RANK[level]);

/* The level a slack reads as, with no memory. */
export function rawLevel(slack, policy = PROMISE_POLICY) {
  if (slack === null || slack === undefined || !Number.isFinite(slack)) return 'NORMAL';
  if (slack < 0) return 'MISS';
  if (slack <= policy.URGENT_AT_MIN) return 'URGENT';
  if (slack <= policy.PUSH_AT_MIN) return 'PUSH';
  if (slack <= policy.ATTENTION_AT_MIN) return 'ATTENTION';
  return 'NORMAL';
}

/* The level, given where it stood. Worse is immediate; better only once clearly better. */
export function nextLevel(previous, slack, policy = PROMISE_POLICY) {
  const now = rawLevel(slack, policy);
  const prev = LEVELS.includes(previous) ? previous : 'NORMAL';
  if (rankOf(now) >= rankOf(prev)) return now;
  const eased = rawLevel(slack - policy.HYSTERESIS_MIN, policy);
  return rankOf(eased) < rankOf(prev) ? eased : prev;
}

/* CLOSE SLACK FOR ONE STOP.
 *
 *   stop:     { time_commitment, planned_arrival_min, planned_departure_min, planned_service_minutes }
 *   arrival:  the forecast arrival in minutes past local midnight
 *
 * Returns null when there is no promise to keep (a soft preference is not one), or when there is
 * no forecast. Otherwise the window it is being measured against, the effective arrival (after
 * any wait for the window to open), the forecast finish and the slack. */
export function closeSlack(stop, arrival) {
  const text = (stop && stop.time_commitment) || '';
  const iv = text ? commitmentInterval(text) : null;
  if (!iv || !iv.intervals || !iv.intervals.length) return null;
  if (arrival === null || arrival === undefined || !Number.isFinite(Number(arrival))) return null;
  const a = Number(arrival);
  const pa = num(stop.planned_arrival_min), pd = num(stop.planned_departure_min);
  const service = pa !== null && pd !== null && pd >= pa ? pd - pa : (num(stop.planned_service_minutes) || 0);

  /* Which of the customer's windows is this delivery aiming at? The one the approved plan put it
     in; failing that, the first one it can still reach. A driver early for that window waits. */
  const ranges = iv.intervals.slice().sort((x, y) => x.start - y.start);
  const planned = pa !== null ? ranges.find((r) => pa >= r.start && pa <= r.end) : null;
  const target = planned || ranges.find((r) => a <= r.end) || ranges[ranges.length - 1];
  const effectiveArrival = Math.max(a, target.start);
  const finish = effectiveArrival + service;
  /* A WIDE WEBSITE WINDOW IS KEPT BY THE ARRIVAL (planner-fit-1, commitments.mjs measuresOf): its slack is the end
     less the forecast arrival, as for a texted window. An appointment or a done-by keeps the finish. */
  if (iv.measures === MEASURES.ARRIVAL) {
    return { promise: text, measures: MEASURES.ARRIVAL, promise_basis: 'CUSTOMER_WINDOW',
      window_start: target.start, window_end: target.end, forecast_arrival: a, effective_arrival: effectiveArrival,
      waits_minutes: Math.max(0, target.start - a), forecast_finish: finish, slack: target.end - effectiveArrival };
  }
  return {
    promise: text,
    /* The customer's own "not after" is a done-by promise (see the header): finish, unchanged. */
    measures: MEASURES.FINISH,
    promise_basis: 'CUSTOMER_WINDOW',
    window_start: target.start,
    window_end: target.end,
    forecast_arrival: a,
    effective_arrival: effectiveArrival,
    waits_minutes: Math.max(0, target.start - a),
    forecast_finish: finish,
    slack: target.end - finish
  };
}

/* THE WINDOW THE CUSTOMER WAS TEXTED IS A PROMISE TOO (CUSTOMER PROMISE 2, 2026-09-25).
 *
 * Once Lyle sends the day-before text, the customer plans their Saturday around "between 8 and 2".
 * Until now the day-of check only knew the customer's own window (`time_commitment`), so a
 * customer who gave none, or whose own window was wider than the text, could be let down without a
 * card. `told` is the structured snapshot of what was sent (customer_message_snapshots, the latest
 * per stop) — the promise HSF actually made, never "what they were last told" by a driver.
 * Named for the promise, not the telling: lateness here is measured against a commitment.
 *
 * IT IS AN ARRIVAL WINDOW, WHATEVER IT WAS BUILT FROM (promise-arrival-1, production 2026-10-24). This used to
 * measure the FINISH whenever the snapshot carried a customer commitment ("built from the customer's own window"),
 * on the theory that such a text promised the whole delivery inside it. The text has never said that: since
 * day-before-style-1 (2026-10-16) every one reads "<driver> will be your driver, arriving between X and Y". On
 * Sat 10/24 that theory buzzed Lyle URGENT for Brett (arrive 3:44 inside 1:45-4:15, finish 4:39: "projected to miss
 * by 24 min") and called Brandi tight (arrive 2:56 inside 1:00-3:30, "4 min to spare"); both were on time. So:
 *
 *   ARRIVAL   slack = the texted end - the forecast arrival. The finish is reported, never judged here. (The
 *             customer's own window, when there is one, is still judged on finish by closeSlack: that is their
 *             done-by, and worseSlack lets the closer of the two speak.)
 *   FINISH    only for the one text that IS a done-by: a customer with something on after the window, texted "we
 *             will be there before it" (appointmentGap side BEFORE, read from the snapshot's commitment exactly as
 *             the text was built). There the delivery must be FINISHED before that starts, and arriving after the
 *             texted end is late too, so the closer of the two speaks.
 *
 * Early is never a risk. The levels, thresholds and hysteresis are the same PROMISE_POLICY, so a
 * six-hour window that the day wobbles inside raises nothing at all (2026-09-05: arrived 12:58 inside
 * "12:40 to 2:10", then a 100-minute stack: kept). */
export function dayBeforePromiseSlack(stop, arrival, promised) {
  if (!promised) return null;
  const s = num(promised.range_start_min), e = num(promised.range_end_min);
  if (s === null || e === null || !(e > s)) return null;
  if (arrival === null || arrival === undefined || !Number.isFinite(Number(arrival))) return null;
  const a = Number(arrival);
  const pa = num(stop && stop.planned_arrival_min), pd = num(stop && stop.planned_departure_min);
  const service = pa !== null && pd !== null && pd >= pa ? pd - pa : 0;
  const finish = a + service;
  const texted = 'the ' + clockWords(s) + ' to ' + clockWords(e) + ' window from the day-before text';
  const arrivalSlack = e - a;
  let gap = null;
  try {
    gap = promised.commitment ? appointmentGap({ commitmentText: promised.commitment, rangeStart: s, rangeEnd: e }) : null;
  } catch { gap = null; }
  const doneBy = gap && gap.side === 'BEFORE' ? gap.gapStart : null;
  const finishSlack = doneBy !== null ? doneBy - finish : null;
  const byFinish = finishSlack !== null && finishSlack < arrivalSlack;
  return {
    promise: byFinish ? texted + ', finished before ' + clockWords(doneBy) + ' (they have something on then)' : texted,
    measures: byFinish ? MEASURES.FINISH : MEASURES.ARRIVAL,
    promise_basis: 'DAY_BEFORE_TEXT',
    window_start: s,
    window_end: byFinish ? doneBy : e,
    forecast_arrival: a,
    effective_arrival: a,
    waits_minutes: 0,
    forecast_finish: finish,
    slack: byFinish ? finishSlack : arrivalSlack
  };
}

/* The promise closer to breaking is the one that speaks for the stop. */
export function worseSlack(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return b.slack < a.slack ? b : a;
}

/* THE CUSTOMER UPDATE HSF PREPARES — AND NEVER SENDS.
 *
 * Only when the forecast is clearly outside the promise: inside it, nobody is texted; a few minutes
 * over is watched. The time is the forecast rounded UP to five minutes and said as "around", because
 * the projection is built from the plan's estimates and a driver's reports, not from live traffic,
 * and a customer should not be handed a minute HSF does not know. A projection resting on a long
 * silence gives no time at all — the driver gets a call first.
 *
 * MR. + LAST NAME (owner rule 2026-09-25, superseding "first name only, never guess a Mr."). The
 * salutation comes from customer-name.mjs like every other customer text; a title recorded on the
 * order is kept. With no usable last name there is no draft: the reason says CUSTOMER LAST NAME
 * NEEDED and the card asks for it. No em dash (owner rule for customer drafts). */
export function customerUpdateDraft({ customerName, customerTitle = null, forecastArrivalMin, minutesOver,
                                      stale = false, actor = null, policy = PROMISE_POLICY } = {}) {
  if (!Number.isFinite(minutesOver) || minutesOver <= policy.CUSTOMER_UPDATE_OVER_MIN) {
    return { needed: false, reason: minutesOver > 0 ? 'WATCHING' : 'INSIDE_PROMISE', text: null };
  }
  if (stale || !Number.isFinite(forecastArrivalMin)) {
    return { needed: true, reason: 'CALL_THE_DRIVER_FIRST', text: null,
      why: 'The forecast rests on a report that is too old to give a customer a time. ' +
           'Call the driver, then text the customer.' };
  }
  const around = Math.ceil(forecastArrivalMin / 5) * 5;
  const who = customerSalutation(customerName, { title: customerTitle });
  if (!who.ok) {
    return { needed: true, reason: LAST_NAME_NEEDED, text: null, estimate_min: around,
      blocked_reason: LAST_NAME_NEEDED_WORDS, sends_itself: false,
      why: LAST_NAME_NEEDED_WORDS + '. Add their name to the order (and Mr. or Ms. if you know it); ' +
           'HSF greets by title and surname, or by first name when the name is unclear.' };
  }
  const text = 'Hi ' + who.salutation + ', ' + senderPhrase(actor) +
    ' We’re running a little behind the window we gave you. Our current estimate is around ' +
    clockWords(around) + '. I wanted to keep you updated, and I appreciate your patience.';
  return { needed: true, reason: 'OUTSIDE_PROMISE', text: text.replace(/—/g, ','),
           estimate_min: around, sends_itself: false };
}

/* ------------------------------------------------ WHEN A CUSTOMER NEEDS TELLING AGAIN (CL1)
 *
 * Preparing the draft was the whole loop: the card offered COPY and nothing else, so sending the
 * text changed nothing HSF could see. The card cleared only when the forecast recovered, which
 * meant the one thing a person could actually do about it was invisible, and the same draft came
 * back on every refresh.
 *
 * An update that was sent is now recorded against WHAT THE CUSTOMER WAS TOLD, not against a
 * clock: the level HSF was at, and the time it quoted. That identity is what makes a repeat
 * honest. A customer told "around 3:20" does not need another text because the forecast moved to
 * 3:22; they do need one when it becomes 4:15, and they need one when a tight promise becomes a
 * projected miss.
 *
 * MATERIAL means one of two things, and nothing else:
 *   the level got worse          ATTENTION -> PUSH -> URGENT -> MISS
 *   the quoted time moved by at least RE_UPDATE_AFTER_MIN
 * A quieter forecast never triggers a text. Nobody wants "good news, we are less late". */
export const RE_UPDATE_AFTER_MIN = 20;

/* The stable identity of an update: who, at what level, quoting what time. The estimate is
   bucketed to the same five minutes the draft quotes, so a one-minute wobble is the same promise
   to the customer and the same key here. */
export function updateKey({ orderId, routeStopId, level, estimateMin }) {
  const est = Number.isFinite(estimateMin) ? Math.ceil(estimateMin / 5) * 5 : 'none';
  return ['CUSTOMER_UPDATE', orderId || routeStopId || 'unknown', level || 'NONE', est].join('|');
}

/* Has this customer already been told this? `sent` is the last recorded update for the stop
   ({ level, estimate_min }), or null. */
export function updateAlreadySent(sent, { level, estimateMin }) {
  if (!sent) return false;
  if (rankOf(level) > rankOf(sent.level)) return false;            // it got worse: tell them
  const before = num(sent.estimate_min);
  const now = Number.isFinite(estimateMin) ? Math.ceil(estimateMin / 5) * 5 : null;
  if (before === null || now === null) return true;                 // no time to compare: told
  /* LATER ONLY. A forecast that improves is good news, and nobody texts a customer to say they
     are slightly less late than the last text said. */
  return (now - before) < RE_UPDATE_AFTER_MIN;
}

/* Why a second update is warranted, in words a person can check. */
export function reUpdateReason(sent, { level, estimateMin }) {
  if (!sent) return null;
  if (rankOf(level) > rankOf(sent.level)) return 'It got worse since you told them.';
  const before = num(sent.estimate_min);
  const now = Number.isFinite(estimateMin) ? Math.ceil(estimateMin / 5) * 5 : null;
  if (before !== null && now !== null && (now - before) >= RE_UPDATE_AFTER_MIN) {
    return 'The time has moved ' + (now - before) + ' minutes later since you told them.';
  }
  return null;
}

/* What a card or a push says about a level. No customer name: this is also the lock-screen text.
   ARRIVE OR FINISH, NEVER "MISS" ON ITS OWN (promise-arrival-1): the words say what was measured, so "projected to
   arrive after the window" can be checked against the day-before text the customer holds. */
export function levelWords(level, measures = MEASURES.ARRIVAL) {
  const finish = measures === MEASURES.FINISH;
  switch (level) {
    case 'ATTENTION': return finish ? 'Finishing close to the end of the window' : 'Arriving close to the end of the window';
    case 'PUSH': return finish ? 'Finishing very close to the end of the window' : 'Arriving very close to the end of the window';
    case 'URGENT': return finish ? 'About to finish after the window' : 'About to arrive after the window';
    case 'MISS': return finish ? 'Projected to finish after the window' : 'Projected to arrive after the window';
    default: return finish ? 'Finishing inside the window' : 'Arriving inside the window';
  }
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
