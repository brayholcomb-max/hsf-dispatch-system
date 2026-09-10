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
export function preflightFrom({ date, orders, sales, makeGoods, availableDrivers,
                                plan, routes, approvedRoutes, availabilityRows,
                                phoneExceptions } = {}) {
  const blockers = [], warnings = [];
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
    paid_minutes: paidMinutes || null,
    starts_at: a ? a.starts_at_barn : null,
    finishes_at: a ? a.finishes : null,
    loads: a ? Number(a.loads || 0) : null,
    reloads: a ? Number(a.reloads || 0) : null
  };

  /* One delivery is not "1 deliveries". */
  const deliveries = (n) => n + (n === 1 ? ' delivery' : ' deliveries');
  const answer = (state, headline, detail, action) =>
    ({ ...shape, state, headline, detail, primary_action: action || null,
       blockers, warnings });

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
  if (violations) {
    blockers.push({ code: 'WINDOW_VIOLATION',
      says: violations + ' customer ' + (violations === 1 ? 'promise' : 'promises') +
            ' cannot be kept by this plan.' });
  }

  /* ---- THE ONE THAT MATTERS THIS WEEK ----------------------------------
     A driver said yes to "can you work Saturday". Nobody asked "until when",
     and the plan runs to half past five. Saying READY here would be HSF
     assuming an answer on a teenager's behalf. */
  const byDriver = new Map();
  for (const r of (availabilityRows || [])) byDriver.set(r.driver_id, r);
  const unconfirmed = [];
  for (const asn of assignments) {
    const av = byDriver.get(asn.driver_id);
    const hardEnd = av && (av.end_is_hard === 1 || av.end_is_hard === true)
      ? parseClock(av.estimated_end) : null;
    const finish = finishMinutes(asn);
    if (hardEnd !== null && finish !== null && finish > hardEnd) {
      blockers.push({ code: 'PAST_HARD_END', driver_id: asn.driver_id,
        driver_name: asn.driver_name,
        says: (asn.driver_name || 'The driver') + ' has to be done by ' +
              hhmm(hardEnd) + ' and this route runs to ' + asn.finishes + '.',
        over_by_minutes: finish - hardEnd });
    } else if (hardEnd === null && finish !== null && paidMinutes >= LONG_DAY_MINUTES) {
      unconfirmed.push({ driver_id: asn.driver_id, driver_name: asn.driver_name,
        finishes: asn.finishes, confirm_by: hhmm(finish + CONFIRM_BUFFER_MINUTES) });
    }
  }

  if (blockers.some((b) => b.code === 'PAST_HARD_END')) {
    const b = blockers.find((x) => x.code === 'PAST_HARD_END');
    return answer('DOES_NOT_FIT',
      'This route does not fit ' + (b.driver_name || 'the driver') + "'s day.",
      b.says + ' Someone else has to take part of it, or it moves.',
      { label: 'SEE WHAT WOULD FIX IT', act: 'go-contingency' });
  }

  if (unconfirmed.length) {
    const u = unconfirmed[0];
    return answer('NEEDS_DRIVER_CONFIRMATION',
      deliveries(shape.deliveries) + ' · ' + shape.starts_at + ' to ' + shape.finishes_at,
      'Check ' + (u.driver_name || 'the driver') + ' can work until about ' +
        u.confirm_by + '. He said yes to Saturday, not to a nine hour one.',
      { label: 'RECORD HIS ANSWER', act: 'driver-hours', id: u.driver_id });
  }

  if (blockers.length) {
    /* A CUSTOMER NOBODY CAN TAKE IS A STAFFING QUESTION, NOT A ROUTING ONE
       (5.0H.78).

       This sent Lyle to the routes screen, where he would look at a plan that
       is already the best plan available for the people who said yes, and find
       nothing to change. The thing that would actually fix it is a phone call,
       and HSF can now work out whose. */
    if (blockers[0].code === 'UNASSIGNED') {
      return answer('BLOCKED', 'Saturday cannot be sent yet.',
        blockers[0].says + ' Nobody who said yes has room for it.',
        { label: 'SEE WHO COULD TAKE IT', act: 'go-contingency' });
    }
    return answer('BLOCKED', 'Saturday cannot be sent yet.',
      blockers[0].says, { label: 'OPEN SATURDAY', act: 'go-routes' });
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
  if (total && approved >= total) {
    return answer('SENT', "Saturday is on the driver's phone.",
      deliveries(shape.deliveries) + ' · ' + shape.starts_at + ' to ' + shape.finishes_at,
      { label: 'SEE SATURDAY', act: 'go-routes' });
  }

  return answer('READY_TO_SEND', 'Saturday is ready.',
    deliveries(shape.deliveries) + ' · ' + shape.sales + ' paid' +
      (shape.make_goods ? ' and ' + shape.make_goods + ' make-good' : '') +
      ' · ' + shape.starts_at + ' to ' + shape.finishes_at,
    { label: 'REVIEW & SEND SATURDAY', act: 'go-routes' });
}
