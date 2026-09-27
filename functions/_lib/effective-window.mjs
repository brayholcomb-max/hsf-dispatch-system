/* THE HOURS A DRIVER CAN BE PLANNED FOR (ST1, OS1 B1, owner rule of 2026-09-27).
 *
 * Four different things used to share two columns, and the planner could not tell them apart:
 *
 *   GENERAL AVAILABILITY   what the driver said he can do that day (`driver_availability`: start, end,
 *                          the "must be done by" tick, and who entered the end — `end_basis`).
 *   ROUTE-DERIVED OFFER    the shift a staffing plan would like him to work (`driver_outreach`
 *                          WORK_OFFER). A proposal, never a limit.
 *   ACCEPTED WORK WINDOW   the offer he said YES to (`driver_availability.commit_offer_id`).
 *   ASSIGNMENT             the approved route. Output, never input.
 *
 * On 9/26 Conrad had agreed to about 7:30–12:15, the end was stored as an estimate, an estimate costs
 * $3 an hour to overrun, and the plan kept him until 4:21 PM. THE OWNER'S RULE, which this function is
 * the one reader of:
 *
 *   - A "must be done by" tick is a hard limit, with NO grace.
 *   - An ACCEPTED offer's end, and an end a person ENTERED for him (`end_basis = 'STATED'`), are hard
 *     limits with ACCEPTED_GRACE_MIN of grace — re-plans drift a few minutes, and a driver who said
 *     "about 12:15" has not refused 12:25. Where several apply, the earliest wins.
 *   - With no stated end the soft default stays: an estimate is costed, never refused. A planner's own
 *     estimated finish (the group round's template, the "whole day" answer) is never a deadline.
 *   - A start is always kept, and an accepted offer never starts him earlier than the offer said.
 *
 * NOTHING HERE CHANGES WHAT WAS ENTERED. An odd time (01:28, an end before the start) is returned as
 * given, with a flag, so a person can be asked. It is never cleared, rounded or "corrected".
 *
 * Pure. No imports, so the planner, staffing, the preflight and the driver screens can all use it. */

/* THE ONE GRACE. Changing it changes every reader at once. */
export const ACCEPTED_GRACE_MIN = 15;

/* Before this, a start is unusual enough to ask about (a teenager at the barn at 1:28 AM). */
const ODD_START_BEFORE_MIN = 5 * 60;

const mins = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t === null || t === undefined ? '' : t).trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const hhmm = (n) => (n === null || n === undefined) ? null
  : String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');

/**
 * @param row    a driver_availability row. `accepted_start` / `accepted_end` (the window of the offer
 *               named by commit_offer_id) are read when the caller joined them; `offer` overrides.
 * @param offer  optional { window_start, window_end } of the accepted offer.
 * @returns { start, end, start_min, end_min, end_is_hard, basis, grace_min, own, accepted, flags }
 *          `end`/`end_min` are the limit the planner keeps (grace included) when end_is_hard, and the
 *          driver's own estimate otherwise (null when he gave none: the caller's assumed day applies).
 *          basis: DRIVER_HARD | ACCEPTED | STATED | DRIVER_SOFT | ASSUMED — what decided the end.
 */
export function effectiveWindow(row, offer = null) {
  const r = row || {};
  const ownStart = mins(r.requested_start), ownEnd = mins(r.estimated_end);
  const hardTick = !!(Number(r.end_is_hard) || r.end_is_hard === true) && ownEnd !== null;
  const stated = String(r.end_basis || '').toUpperCase() === 'STATED' && ownEnd !== null;
  const off = offer || (r.commit_offer_id && (r.accepted_start || r.accepted_end)
    ? { window_start: r.accepted_start, window_end: r.accepted_end } : null);
  const accStart = off ? mins(off.window_start) : null, accEnd = off ? mins(off.window_end) : null;

  /* START: his own, and never earlier than the shift he accepted. */
  const startMin = accStart !== null && (ownStart === null || accStart > ownStart) ? accStart : ownStart;

  /* END: the earliest of the limits that apply. Ties go to the one without grace. */
  const limits = [];
  if (hardTick) limits.push({ min: ownEnd, basis: 'DRIVER_HARD', grace: 0 });
  if (accEnd !== null) {
    limits.push({ min: accEnd + ACCEPTED_GRACE_MIN, basis: 'ACCEPTED', grace: ACCEPTED_GRACE_MIN });
  }
  if (stated && !hardTick) limits.push({ min: ownEnd + ACCEPTED_GRACE_MIN, basis: 'STATED', grace: ACCEPTED_GRACE_MIN });
  limits.sort((a, b) => a.min - b.min || a.grace - b.grace);
  const bind = limits[0] || null;

  const endMin = bind ? bind.min : ownEnd;
  const basis = bind ? bind.basis : (ownEnd !== null ? 'DRIVER_SOFT' : 'ASSUMED');

  const flags = [];
  if (ownStart !== null && ownStart < ODD_START_BEFORE_MIN) flags.push('ODD_START');
  if (ownStart !== null && ownEnd !== null && ownEnd <= ownStart) flags.push('END_NOT_AFTER_START');
  if (startMin !== null && endMin !== null && bind && endMin <= startMin) flags.push('NO_TIME_LEFT');

  return {
    start: hhmm(startMin), end: hhmm(endMin), start_min: startMin, end_min: endMin,
    end_is_hard: !!bind, basis, grace_min: bind ? bind.grace : 0,
    own: { start: r.requested_start || null, end: r.estimated_end || null, hard: hardTick, stated },
    accepted: off && (accStart !== null || accEnd !== null) ? { start: hhmm(accStart), end: hhmm(accEnd) } : null,
    flags
  };
}

/* The words for a flag, so every screen says the same thing and none of them "fixes" the time. */
export function windowFlagWords(flag, name, row) {
  const who = String(name || 'This driver').split(' ')[0];
  const r = row || {};
  if (flag === 'ODD_START') return who + '’s start is recorded as ' + (r.requested_start || '?') +
    '. That is unusual, so it is kept as entered and worth checking with him.';
  if (flag === 'END_NOT_AFTER_START') return who + '’s finish (' + (r.estimated_end || '?') + ') is not after the start (' +
    (r.requested_start || '?') + '). Kept as entered; check it with him.';
  if (flag === 'NO_TIME_LEFT') return who + '’s hours leave no time to work. Kept as entered; check them with him.';
  return null;
}
