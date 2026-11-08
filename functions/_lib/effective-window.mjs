/* THE HOURS A DRIVER CAN BE PLANNED FOR (ST1, OS1 B1, owner rules of 2026-09-27).
 *
 * Five different things, kept apart:
 *
 *   SOFT AVAILABILITY            an end nobody stated as a bound: HSF's group-round template, the
 *                                "whole day" answer, or no end at all. An estimate: costed, never refused.
 *   DRIVER-SUPPLIED HARD         an exact bound a person gave for this driver — the "must be done by"
 *     AVAILABILITY               tick, or an end the driver or Bray entered (`end_basis = 'STATED'`).
 *                                Hard, with NO grace: an exact human deadline is never turned into 15
 *                                extra minutes.
 *   OFFERED WORK WINDOW          a staffing plan's proposed shift (`driver_outreach` WORK_OFFER, not
 *                                answered). A proposal: never an input to the planner.
 *   ACCEPTED WORK WINDOW         the offer he said YES to (`commit_offer_id`). The offer's end is the
 *                                plan's approximate finish ("about 7:30 to 1:30"), so it binds with the
 *                                one operational tolerance, ACCEPTED_OFFER_TOLERANCE_MIN — and only it does.
 *   ASSIGNMENT                   the approved route. Output, never input.
 *
 * On 9/26 Conrad had agreed to about 7:30–12:15, the end was stored as an estimate, an estimate costs $3 an
 * hour to overrun, and the plan kept him until 4:21 PM. Where several limits apply, the earliest wins; a
 * start is always kept, and an accepted offer never starts him earlier than the offer said.
 *
 * NOTHING HERE CHANGES WHAT WAS ENTERED. An odd time (01:28, an end before the start) is returned as given,
 * with a flag, so a person can be asked. It is never cleared, rounded or "corrected".
 *
 * Pure. No imports, so the planner, staffing, the preflight and the repair signals all read it. */

/* THE ONE OPERATIONAL TOLERANCE, and what it applies to: the end of an ACCEPTED, route-derived offer —
   an approximate finish the driver agreed to, which a re-plan may drift past by a few minutes. It never
   applies to a bound a person stated exactly. */
export const ACCEPTED_OFFER_TOLERANCE_MIN = 15;

/* Before this, a start is unusual enough to ask about (a teenager at the barn at 1:28 AM). */
const ODD_START_BEFORE_MIN = 5 * 60;

const mins = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t === null || t === undefined ? '' : t).trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const hhmm = (n) => (n === null || n === undefined) ? null
  : String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');

/**
 * @param row    a driver_availability row. `accepted_start` / `accepted_end` (the window of the offer named
 *               by commit_offer_id) are read when the caller joined them; `offer` overrides.
 * @param offer  optional { window_start, window_end } of the ACCEPTED offer.
 * @returns {
 *   start, end, start_min, end_min   what the planner uses. `end` is the bound when end_is_hard, the
 *                                    driver's estimate otherwise, null when none (the assumed day applies);
 *   end_is_hard, basis               basis: DRIVER_HARD | ACCEPTED_OFFER | DRIVER_SOFT | ASSUMED;
 *   tolerance_min                    0 unless the accepted offer decided the end;
 *   availability { kind: HARD|SOFT|NONE, start, end, ticked, stated }   what the driver gave;
 *   accepted_work { start, end } | null                                  the offer he accepted;
 *   flags                            ODD_START | END_NOT_AFTER_START | NO_TIME_LEFT }
 */
export function effectiveWindow(row, offer = null) {
  const r = row || {};
  const ownStart = mins(r.requested_start), ownEnd = mins(r.estimated_end);
  const ticked = !!(Number(r.end_is_hard) || r.end_is_hard === true) && ownEnd !== null;
  const stated = String(r.end_basis || '').toUpperCase() === 'STATED' && ownEnd !== null;
  const off = offer || (r.commit_offer_id && (r.accepted_start || r.accepted_end)
    ? { window_start: r.accepted_start, window_end: r.accepted_end } : null);
  const accStart = off ? mins(off.window_start) : null, accEnd = off ? mins(off.window_end) : null;

  /* START: his own, and never earlier than the shift he accepted. */
  const startMin = accStart !== null && (ownStart === null || accStart > ownStart) ? accStart : ownStart;

  /* END: the earliest bound that applies. On a tie the exact human bound wins (no tolerance). */
  const limits = [];
  if (ticked || stated) limits.push({ min: ownEnd, basis: 'DRIVER_HARD', tol: 0 });
  if (accEnd !== null) limits.push({ min: accEnd + ACCEPTED_OFFER_TOLERANCE_MIN, basis: 'ACCEPTED_OFFER', tol: ACCEPTED_OFFER_TOLERANCE_MIN });
  limits.sort((a, b) => a.min - b.min || a.tol - b.tol);
  const bind = limits[0] || null;

  const endMin = bind ? bind.min : ownEnd;
  const basis = bind ? bind.basis : (ownEnd !== null ? 'DRIVER_SOFT' : 'ASSUMED');

  const flags = [];
  if (ownStart !== null && ownStart < ODD_START_BEFORE_MIN) flags.push('ODD_START');
  if (ownStart !== null && ownEnd !== null && ownEnd <= ownStart) flags.push('END_NOT_AFTER_START');
  if (startMin !== null && endMin !== null && bind && endMin <= startMin) flags.push('NO_TIME_LEFT');

  return {
    start: hhmm(startMin), end: hhmm(endMin), start_min: startMin, end_min: endMin,
    end_is_hard: !!bind, basis, tolerance_min: bind ? bind.tol : 0,
    /* WHERE HIS END IS MEASURED (day-recovery-1, owner 2026-11-08): LAST_DELIVERY unless he must be back at the barn. */
    end_measure: endMeasureOf(r),
    availability: { kind: (ticked || stated) ? 'HARD' : (ownStart !== null || ownEnd !== null ? 'SOFT' : 'NONE'),
      start: r.requested_start || null, end: r.estimated_end || null, ticked, stated },
    accepted_work: off && (accStart !== null || accEnd !== null) ? { start: hhmm(accStart), end: hhmm(accEnd) } : null,
    flags
  };
}

/* WHAT A DRIVER'S STATED END MEASURES (day-recovery-1, owner Sunday 2026-11-08, Warrick F's breakdown: "till 4" means his last
   delivery is done by 4 and he goes home; the app counted the drive back to the barn and refused a stop that fit).
     LAST_DELIVERY  his last delivery done by the end he said, then he goes home (the default: NULL reads as this, and it
                    is also where his pay stops, owner pay rule 11/2);
     BACK_AT_BARN   he has to be back at the barn by it (the drive back and shutdown count).
   driver_availability.end_measure (0124). Never confuse with end_basis (who stated the end). */
export const END_MEASURES = Object.freeze(['LAST_DELIVERY', 'BACK_AT_BARN']);
export function endMeasureOf(row) {
  return String((row && row.end_measure) || '').toUpperCase() === 'BACK_AT_BARN' ? 'BACK_AT_BARN' : 'LAST_DELIVERY';
}
export function endMeasureWords(measure) {
  return measure === 'BACK_AT_BARN' ? 'back at the barn by then' : 'last delivery done by then, then he goes home';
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
