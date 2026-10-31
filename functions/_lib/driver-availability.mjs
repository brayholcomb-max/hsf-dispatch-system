/* THE DRIVER'S OWN HAND ON HIS OWN AVAILABILITY (LC1, 2026-09-23).
 *
 * WHAT WAS ACTUALLY MISSING. Every state this business needs about a driver's Saturday already
 * existed before this pass. `driver_availability` has carried a date, a start, an end, a hard-end
 * flag, YES/MAYBE/NO, a soft level and the offer a yes was given against since 0038 and 0074. The
 * planner has always honoured a stated window; `statusOf` has always told apart "could work",
 * "was offered work", "accepted work" and "is on the route"; a broken commitment has always
 * raised a card. None of that is new here and none of it is rebuilt here.
 *
 * What was missing was the driver. Every one of those rows could only be written by Bray, from a
 * group chat, by hand. Production says exactly what that costs: of 54 availability rows, 36 are
 * PENDING and were never closed, `soft_level` is NULL on every single one, `commit_offer_id` is
 * NULL on every single one, and the only two rows in the whole history that carry real stated
 * hours were typed by the owner himself. The richer half of the model was unreachable because
 * nobody could reach it.
 *
 * So this file adds one thing: a way for the person who actually knows the answer to give it.
 *
 * IT IS NOT A SECOND AVAILABILITY SYSTEM. There is one table, one writer and one vocabulary. A
 * driver's answer goes through `recordOutreach(action: 'answer')` — the same call Bray's screen
 * makes — so a YES from a phone and a YES Bray typed are the same row, read the same way, by the
 * same planner. What this adds around that call is the part that is genuinely different when the
 * person answering is the driver rather than the person running the day:
 *
 *   1. HOURS ARE NEVER INVENTED. Bray's ask writes a template 08:00–15:00 so a group message has
 *      something to say. A driver's answer must not: if he did not give a time, the column stays
 *      NULL, because "8 to 3" appearing under his name is HSF telling the planner something he
 *      never said. Production has 36 rows carrying that template and not one of them is a
 *      statement by a driver.
 *   2. CHANGING AN ACCEPTED COMMITMENT IS NEVER QUIET. He is allowed to do it — plans change, and
 *      a driver who cannot tell HSF simply does not turn up, which is strictly worse. But he is
 *      shown what HSF had him down for before he changes it, and the change raises the same
 *      DRIVER_COMMITMENT_CHANGED card Bray's path raises.
 *   3. SAYING HE COULD WORK IS NOT SAYING HE WILL. A MAYBE is a bench answer. Nothing here can
 *      put a soft-available driver on a route; the confirmed crew is `response = 'YES'` and only
 *      that (day-inputs.mjs), and a test pins it.
 *   4. THE 7 PM BARN RULE IS THE PLANNER'S, NOT THIS FILE'S. Hours that cannot get a truck home
 *      by then are recorded exactly as given and reported back in the owner's own words. They are
 *      never clipped, never rounded into range and never refused.
 */
import { recordOutreach, statusOf, STATUS_WORDS, dayPhrase } from './outreach.mjs';
import { canonicalOf, STATE_WORDS } from './availability-state.mjs';
import { defaultAssumptions, ASSUMED_DRIVER_START_MIN, ASSUMED_DRIVER_END_MIN } from './optimizer/adapter.mjs';
import { businessToday, addDays, daysBetween } from './business-date.mjs';

/* Where an answer came from. `GROUP_CHAT` and `OWNER` are the two that exist in production; this
   is the third, and it is the only one that means the driver said it himself. */
export const DRIVER_SOURCE = 'DRIVER_APP';

export const ANSWERS = Object.freeze(['YES', 'MAYBE', 'NO']);

/* How far out a driver may answer. The same horizon the staffing engine plans over, so a driver
   can never answer for a day HSF is not yet thinking about. */
export const HORIZON_DAYS = 21;

const BARN_RETURN_MIN = defaultAssumptions().dayLatestReturnMin;

/* Past relative to the business day being worked, not to the wall clock. `isPastBusinessDate`
   answers against the real now, which is right for a live request and wrong for anything that is
   handed a `today` — a fixture day in 2031 is not "past" just because the machine says 2026. */
const isPast = (date, today) => String(date) < String(today);

const mins = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const clockWords = (n) => (n === null || n === undefined) ? null
  : (((Math.floor(n / 60) % 12) || 12) + ':' + String(n % 60).padStart(2, '0') + ' ' + (n < 12 * 60 ? 'AM' : 'PM'));

/* WHAT THE PLANNER DOES WITH A YES THAT CARRIES NO HOURS.
 *
 * `adapter.mjs` falls back to an ordinary day for a confirmed driver who gave no times, and it has
 * to: a route needs a bound at both ends, and refusing to plan somebody who said yes would be
 * worse than assuming a normal shift. But the assumption was invisible — nothing had ever told the
 * one person who could correct it that HSF was holding him to hours he never gave.
 *
 * Imported from the planner rather than retyped, so this sentence can never drift away from the
 * day the planner actually builds. */
export const assumedHoursWords = () =>
  'If you do not give times, HSF plans you for an ordinary day, about ' +
  clockWords(ASSUMED_DRIVER_START_MIN) + ' to ' + clockWords(ASSUMED_DRIVER_END_MIN) +
  '. Give times if that is not right for you.';

/* A TIME A PERSON TYPED, OR NOTHING AT ALL.
 *
 * Returns { ok, value } rather than a bare value so "he left it blank" and "he typed something
 * this cannot read" stay different facts. Silently turning an unreadable time into NULL is how a
 * driver ends up recorded as having given no hours when he thought he gave some. */
export function readTime(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return { ok: true, value: null };
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return { ok: false, value: null, why: 'A time looks like 09:00.' };
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return { ok: false, value: null, why: 'That is not a time on the clock.' };
  return { ok: true, value: String(h).padStart(2, '0') + ':' + m[2] };
}

/* WHAT HSF CAN AND CANNOT DO WITH THE HOURS HE GAVE.
 *
 * Reported, never enforced. The planner owns the 7 PM rule and `outreach.mjs` owns who is worth
 * asking; this only puts the consequence in front of the driver at the moment he types it, so he
 * finds out from the app rather than from a phone call that never comes. */
export function hoursNote({ start, end, end_is_hard: hard }) {
  const s = mins(start), e = mins(end);
  if (s !== null && e !== null && e <= s) {
    return { ok: false, says: 'The finish time is before the start time.' };
  }
  if (s !== null && s >= BARN_RETURN_MIN - 60) {
    return { ok: true, usable: false,
      says: 'HSF needs every truck back at the barn by ' + clockWords(BARN_RETURN_MIN) +
        ', so a start at ' + clockWords(s) + ' is not something we can build a route around. ' +
        'It is recorded, and it is worth telling Mr. Ashcroft directly.' };
  }
  if (hard && e !== null) {
    return { ok: true, usable: true,
      says: 'Recorded as a hard finish. No route will be built that runs past ' + clockWords(e) + '.' };
  }
  if (e !== null) {
    /* ST1 (owner rule 2026-09-27): a finish a person gives is an exact bound the planner keeps, with no
       grace (effective-window.mjs). Said plainly, so he knows what his number does. */
    return { ok: true, usable: true,
      says: 'Recorded as your finish. No route will be built that runs past ' + clockWords(e) + '.' };
  }
  return { ok: true, usable: true, says: null };
}

/* ------------------------------------------------------------------ what the driver sees */

/* THE DAYS HSF IS ACTUALLY WORKING.
 *
 * Derived from real work — booked orders, an availability round already opened, or a route — and
 * never from an invented calendar. HSF delivers on Saturdays, but "the next four Saturdays" is a
 * schedule this file would be making up; a day nobody has booked anything for is not a day a
 * driver should be answering questions about. */
export async function answerableDays(db, { today = businessToday(), horizon = HORIZON_DAYS } = {}) {
  const last = addDays(today, horizon);
  const { results = [] } = await db.prepare(
    `SELECT date FROM (
        SELECT DISTINCT COALESCE(planned_date, requested_date) AS date FROM orders
          WHERE COALESCE(planned_date, requested_date) IS NOT NULL
            AND archived_at IS NULL AND order_status NOT IN ('CANCELLED','CANCELED')
        UNION
        SELECT DISTINCT delivery_date AS date FROM driver_availability
        UNION
        SELECT DISTINCT route_date AS date FROM routes
      ) WHERE date >= ? AND date <= ? ORDER BY date`
  ).bind(today, last).all().catch(() => ({ results: [] }));
  return results.map((r) => r.date).filter(Boolean);
}

/* ONE DAY, AS THE DRIVER WHO HAS TO LIVE IT SEES IT. */
export async function driverDayView(db, driverId, date, { today = businessToday() } = {}) {
  const [av, offer, route] = await Promise.all([
    db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`)
      .bind(date, driverId).first().catch(() => null),
    /* An offer is on his phone only when the owner SAID he sent it. Copying the words is not sending them. */
    db.prepare(`SELECT * FROM driver_outreach WHERE delivery_date = ? AND driver_id = ? AND kind = 'WORK_OFFER'
                 AND state = 'SENT' ORDER BY created_at DESC LIMIT 1`)
      .bind(date, driverId).first().catch(() => null),
    db.prepare(`SELECT r.id, r.status, (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id) AS stops
                  FROM routes r WHERE r.route_date = ? AND r.driver_id = ? LIMIT 1`)
      .bind(date, driverId).first().catch(() => null)
  ]);

  const assigned = !!(route && Number(route.stops) > 0);
  const status = statusOf(av, { liveOffer: offer, assigned });
  const answer = av ? String(av.response || '').toUpperCase() : null;

  /* WHEN THE ROUTE AND THE ANSWER DISAGREE.
   *
   * `statusOf` answers ASSIGNED before it reads the response, which is right for the operator
   * board — being on the route is the fact that matters when you are looking at a day. It is wrong
   * on the driver's own screen: a driver who has told HSF he cannot make it must not open the app
   * and read "On the route", because that is the app telling him his answer did not land.
   *
   * So the disagreement is named rather than resolved. The row is untouched and the route is
   * untouched; the operator side already raises this from its own reading of the same two facts
   * (operator-events.mjs), and nothing here removes a driver from a day. */
  const conflict = assigned && answer === 'NO' ? 'SAID_NO_BUT_STILL_ON_THE_ROUTE' : null;

  /* WHAT HE WOULD BE GIVING UP. Only ever true of accepted work — an offer he has not answered
     is not a commitment, and a plan that happens to include him is not one either. */
  /* "CAN DRIVE" is his answer. "COMMITTED" is derived: it needs a work offer he accepted. */
  const canDrive = !!(av && answer === 'YES');
  const committed = canDrive && !!av.commit_offer_id;
  const holdsWork = committed;
  const canon = canonicalOf(av, { asked: !!offer });

  return {
    date,
    phrase: dayPhrase(date, today),
    past: isPast(date, today),
    days_away: daysBetween(today, date),
    status,
    /* The driver reads his own answer first; ASSIGNED is only the headline when it agrees with it. */
    status_words: conflict ? 'You said you can’t, and you are still on the route'
      : (STATUS_WORDS[status] || null),
    conflict,
    answer: answer && ANSWERS.includes(answer) ? answer : null,
    /* THE CONTRACT (availability-state.mjs): one of NOT_ASKED, ASKED, CAN_DRIVE, CANNOT_DRIVE, MAYBE. */
    state: canon.state, state_words: STATE_WORDS[canon.state], contract_window: canon.window,
    asked_at: canon.asked_at, responded_at: canon.responded_at, response_source: canon.response_source,
    override: canon.override, can_drive: canDrive,
    window: av && (av.requested_start || av.estimated_end)
      ? { start: av.requested_start || null, end: av.estimated_end || null, end_is_hard: !!av.end_is_hard }
      : null,
    /* Whether the hours on file are his or a template somebody wrote to ask him the question.
       A PENDING row's 08:00–15:00 is the ask, not the answer, and the screen must not show it
       back to him as though he had said it. */
    hours_are_his: !!(av && av.requested_start && answer && answer !== 'PENDING' &&
      String(av.source || '') === DRIVER_SOURCE),
    note: (av && av.note) || null,
    /* Said whenever HSF would be planning him on hours he did not give — which is exactly when he
       can still do something about it. */
    assumed_hours: (!av || !av.requested_start) ? assumedHoursWords() : null,
    committed,
    holds_work: holdsWork,
    /* AN OFFER THAT WAS ACTUALLY SENT TO HIM, as opposed to one the plan would like to make.
       The difference decides what his YES means, so it is a fact read from the record of what
       left Bray's phone, never from what the staffing engine currently wants. */
    live_offer_id: offer ? offer.id : null,
    offered_work: offer ? { start: offer.window_start || null, end: offer.window_end || null,
      deliveries: offer.deliveries === null || offer.deliveries === undefined ? null : Number(offer.deliveries),
      pay_cents: offer.pay_cents === null || offer.pay_cents === undefined ? null : Number(offer.pay_cents) } : null,
    assigned,
    /* The sentence a driver must read BEFORE he changes an answer HSF has built a day on. */
    changing_means: conflict
      ? 'HSF has your answer. Somebody still needs to take you off this route, so tell Mr. Ashcroft directly as well.'
      : (assigned
        ? 'You are on the route for this day. If your plans have changed, say so here and HSF will work the day out again.'
        : (committed
          ? 'You are down as working this day. If that has changed, say so here rather than leaving it.'
          : (canDrive
            ? 'You told us you can drive this day. If that has changed, say so here rather than leaving it.'
            : null))),
    answerable: !isPast(date, today)
  };
}

/* ------------------------------------------------------------------ the answer */

export class DriverAvailabilityError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* HIS ANSWER, WRITTEN THE ONE WAY AVAILABILITY IS EVER WRITTEN.
 *
 * Everything specific to a driver answering for himself happens here; the write itself is
 * delegated, so there is no second path into `driver_availability` to keep in step with the
 * first. */
export async function recordDriverAnswer(db, { driverId, date, answer = null, state = null,
                                               start = null, end = null, end_is_hard = null,
                                               note = null, today = businessToday() }) {
  /* The contract's names are accepted as well as the buttons': CAN_DRIVE is YES, CANNOT_DRIVE is NO. */
  const ALIAS = { CAN_DRIVE: 'YES', CANNOT_DRIVE: 'NO' };
  const asked = String(answer || state || '').toUpperCase();
  const ans = ALIAS[asked] || asked;
  if (!ANSWERS.includes(ans)) {
    throw new DriverAvailabilityError('BAD_ANSWER', 'answer must be YES, MAYBE or NO');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
    throw new DriverAvailabilityError('BAD_DATE', 'date=YYYY-MM-DD is required');
  }
  if (isPast(date, today)) {
    throw new DriverAvailabilityError('DAY_IS_PAST', 'That day is over.');
  }
  if (daysBetween(today, date) > HORIZON_DAYS) {
    throw new DriverAvailabilityError('TOO_FAR_OUT', 'HSF is not planning that far ahead yet.');
  }

  const s = readTime(start), e = readTime(end);
  if (!s.ok) throw new DriverAvailabilityError('BAD_TIME', s.why);
  if (!e.ok) throw new DriverAvailabilityError('BAD_TIME', e.why);

  /* A NO CARRIES NO HOURS. "I can't that day, 9 to 2" is a contradiction, and storing the hours
     beside the no leaves a row that reads as a window to anything scanning for one. */
  const keepHours = ans !== 'NO';
  const hoursGiven = keepHours && (s.value || e.value);
  const check = hoursGiven
    ? hoursNote({ start: s.value, end: e.value, end_is_hard })
    : { ok: true, usable: true, says: null };
  if (!check.ok) throw new DriverAvailabilityError('BAD_HOURS', check.says);

  const before = await driverDayView(db, driverId, date, { today });

  /* HIS YES MEANS WHAT HE WAS ACTUALLY ASKED, AND NOTHING MORE.
   *
   * THE DEFECT THIS EXISTS TO STOP, found by the browser suite. `recordOutreach` decides what
   * kind of answer it is receiving, and when the caller does not say, it falls back to what the
   * CURRENT PLAN would like to do: if the staffing engine has this driver down as somebody to
   * send a work offer to, a YES is read as accepting that work — and an offer row is written
   * retroactively to record terms he was never sent.
   *
   * That is reasonable on Bray's screen. He is looking at the offer, on the phone to the driver,
   * and the offer he is about to make is the subject of the conversation. It is badly wrong on
   * the driver's own screen. A teenager opening the app on a Wednesday and tapping "yes, I can
   * work" would be recorded as having accepted a shift with a barn time, a finish and pay he has
   * never seen; HSF would believe it owes him that work and he would believe he had said he was
   * free. The first either of them would learn otherwise is Saturday morning.
   *
   * So the driver path says which it is, from the record of what was actually SENT to him. With
   * a live offer on his phone, his yes accepts it, on its terms. Without one, his yes is
   * availability — which is what he was asked. */
  const result = await recordOutreach(db, {
    date,
    driver_id: driverId,
    action: 'answer',
    kind: before.live_offer_id ? 'WORK_OFFER' : 'SOFT_ASK',
    answer: ans,
    /* Only ever what he typed. Nothing is defaulted in: a blank start stays blank. */
    start: keepHours ? s.value : null,
    end: keepHours ? e.value : null,
    /* AN END TIME IS AN ESTIMATE UNLESS HE SAID OTHERWISE. Never inferred from the mere presence
       of a finish time: a driver who guesses "about three" has not promised to be done at three,
       and recording that as a deadline builds a route around a promise he did not make. */
    end_is_hard: !!(keepHours && end_is_hard),
    /* He pressed a button. There is no sentence here to interpret. */
    stated: true,
    said: note ? String(note).trim().slice(0, 400) : null,
    source: DRIVER_SOURCE,
    actor: driverId,
    actor_type: 'DRIVER',
    today
  });

  const after = await driverDayView(db, driverId, date, { today });

  return {
    ...result,
    date,
    answer: ans,
    hours: check.says,
    /* Named so the screen can say it plainly rather than inferring it from two states. */
    commitment_changed: !!(before.can_drive && !after.can_drive),
    state: after.state, saved_as: result.saved_as || null,
    was: { status: before.status, answer: before.answer },
    now: { status: after.status, answer: after.answer, window: after.window }
  };
}
