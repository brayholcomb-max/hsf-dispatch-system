/* LC1 — THE DRIVER'S OWN HAND ON HIS OWN AVAILABILITY (2026-09-23).
 *
 * The model was already complete before this pass. What production proves is that half of it was
 * unreachable: of 54 availability rows, `soft_level` is NULL on every one, `commit_offer_id` is
 * NULL on every one, 36 sit PENDING and were never closed, and the only two rows in the entire
 * history carrying real stated hours were typed by the owner. Not because the columns did not
 * work — because the only person who knew the answer could not enter it.
 *
 * So these tests are not about a new vocabulary. They are about four things that have to stay
 * true now that a phone can write the row:
 *
 *   1. ONE WRITER. A driver's YES and Bray's YES are the same row, read the same way.
 *   2. HOURS ARE NEVER INVENTED. A blank stays blank, and HSF says out loud what it will assume.
 *   3. SAYING HE COULD WORK IS NOT SAYING HE WILL. Nothing here can put a soft driver on a route.
 *   4. BREAKING A COMMITMENT IS ALLOWED AND NEVER QUIET.
 */
import { ACCEPTED_GRACE_MIN } from '../../functions/_lib/effective-window.mjs';
import { freshDb, ins } from './_memory-db.mjs';
import { recordDriverAnswer, driverDayView, answerableDays, readTime, hoursNote,
  assumedHoursWords, DRIVER_SOURCE, HORIZON_DAYS, DriverAvailabilityError }
  from '../../functions/_lib/driver-availability.mjs';
import { statusOf } from '../../functions/_lib/outreach.mjs';
import { buildOptInput, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';
import { addDays } from '../../functions/_lib/business-date.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

/* A fixed "today" so every day in this file is a known distance away and nothing depends on the
   clock the suite happens to run at. */
const TODAY = '2031-05-14';
const DAY = '2031-05-17';
const TS = '2031-05-14T13:00:00.000Z';

function world({ date = DAY } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'Lowell Reed', phone: '(555) 010-0001', active: 1,
    role: 'DRIVER', training_status: 'READY', driver_tier: 1, created_at: TS, updated_at: TS });
  ins(raw, 'drivers', { id: 'drv_2', display_name: 'Colby Vance', phone: '(555) 010-0002', active: 1,
    role: 'DRIVER', training_status: 'READY', driver_tier: 2, created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_1', customer_name: 'Dana Fields', canonical_key: 'ord_1',
    phone: '(555) 020-3000', amount_due_cents: 29500, order_status: 'NEW', planned_date: date,
    requested_date: date, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  return { raw, db };
}
const row = (raw, driver = 'drv_1', date = DAY) =>
  raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(driver, date) || null;
const answer = (db, fields) => recordDriverAnswer(db, { driverId: 'drv_1', date: DAY, today: TODAY, ...fields });

/* A live work offer, the way Bray's screen creates one. */
const offerHim = (raw, { driver = 'drv_1', date = DAY, start = '08:00', end = '15:00' } = {}) =>
  ins(raw, 'driver_outreach', { id: 'dox_1', driver_id: driver, delivery_date: date, kind: 'WORK_OFFER',
    state: 'SENT', window_start: start, window_end: end, paid_minutes: 420, pay_cents: 11200,
    deliveries: 3, reloads: 0, reason: 'REQUIRED', created_by: 'BRAY', created_at: TS, sent_at: TS,
    data_mode: 'PRODUCTION' });

console.log('\n== 1-4. one writer, and "I can work" is not "I accept this work" ==');
{
  /* THE DISTINCTION THE WHOLE PASS TURNS ON. A driver tapping YES with nothing on the table has
     said he is available. He has not been given work, nobody has quoted him hours or pay, and
     recording that as accepted work would mean HSF believes it owes him a shift it never offered
     — and that he believes he has one. */
  const { raw, db } = world();
  const r = await answer(db, { answer: 'YES', start: '09:00', end: '14:00', end_is_hard: true });
  const stored = row(raw);
  eq('1. a yes with no work on the table is availability, not a booking', stored.response, 'MAYBE');
  eq('   and it is the strong kind of availability, not a shrug', stored.soft_level, 'AVAILABLE');
  eq('   which the shared status machine calls "could work, not booked"', statusOf(stored), 'SOFT_AVAILABLE');
  eq('2. with the hours he actually typed', [stored.requested_start, stored.estimated_end], ['09:00', '14:00']);
  eq('3. and a hard finish is stored as hard', stored.end_is_hard, 1);
  eq('4. marked as his own words, not a group message', stored.source, DRIVER_SOURCE);
  eq('   there is exactly one row for him on that day', raw.prepare(
    `SELECT COUNT(*) AS n FROM driver_availability WHERE driver_id = 'drv_1' AND delivery_date = ?`).get(DAY).n, 1);
  ok('   the answer reports the hard finish back to him in plain words',
    /hard finish/i.test(r.hours || ''), r.hours);
  ok('   nothing about it is a commitment yet', r.commitment_changed === false, r.commitment_changed);
}

console.log('\n== 4b. the same tap, once there IS work on the table ==');
{
  const { raw, db } = world();
  offerHim(raw);
  await answer(db, { answer: 'YES' });
  const stored = row(raw);
  eq('a yes against a real offer is accepted work', stored.response, 'YES');
  eq('  tied to the exact offer he accepted', stored.commit_offer_id, 'dox_1');
  eq('  on the terms he was actually given, not terms he invented',
    [stored.requested_start, stored.estimated_end], ['08:00', '15:00']);
  eq('  and the status machine calls it confirmed work', statusOf(stored), 'WORK_CONFIRMED');
  eq('  the offer itself is closed out as answered',
    raw.prepare(`SELECT state, answer FROM driver_outreach WHERE id = 'dox_1'`).get(), { state: 'ANSWERED', answer: 'YES' });
}

console.log('\n== 4bb. a plan that WANTS to offer him work is not an offer he has been sent ==');
{
  /* THE DEFECT THIS PINS, which the browser suite found. When the caller does not say what kind
     of answer it is recording, `recordOutreach` falls back to what the current plan would like to
     do — and if the staffing engine has this driver down as somebody to send work to, a YES is
     read as ACCEPTING that work, writing an offer row for terms he was never sent.
     On Bray's screen that is right: the offer is the subject of the call he is on. On a driver's
     own screen it would mean tapping "yes, I can work" books him onto a shift with a barn time,
     a finish and pay he has never seen. */
  const { raw, db } = world();
  /* A STORED STAFFING ANSWER THAT PUTS HIM IN THE PLAN'S MOUTH — and nothing sent to him.
     The shape matters: `outreachView` only reads a driver as somebody to make a WORK OFFER to
     when the day is REQUIRED, he is among `fewest_added` within `required_more`, and there is a
     shift with both ends. Anything looser leaves him a SOFT_ASK and the mutation this pins would
     survive its own test. */
  const shift = { starts_at: '8:00 AM', ends_at: '3:00 PM',
    paid_minutes: 420, pay_cents: 11200, deliveries: 3, reloads: 0 };
  ins(raw, 'operator_settings', { key: 'staffing_fp:' + DAY, updated_at: TS, updated_by: 'SYSTEM',
    value_json: JSON.stringify({ fp: 'x', decision: { date: DAY, state: 'REQUIRED',
      required_more: 1, fewest_added: ['drv_1'], fewest_work: { drv_1: shift },
      ask: [{ driver_id: 'drv_1', work: shift }] } }) });

  await answer(db, { answer: 'YES', start: '09:00', end: '14:00' });
  const stored = row(raw);
  eq('a yes is still only availability while nothing has been sent to him', stored.response, 'MAYBE');
  eq('  he is not tied to terms he has never seen', stored.commit_offer_id, null);
  eq('  and his own hours survive, rather than the plan’s',
    [stored.requested_start, stored.estimated_end], ['09:00', '14:00']);
  eq('  no work offer is invented behind him', raw.prepare(
    `SELECT COUNT(*) AS n FROM driver_outreach WHERE driver_id = 'drv_1' AND kind = 'WORK_OFFER'`).get().n, 0);
}

console.log('\n== 4c. an end time is an estimate unless he says it is a deadline ==');
{
  const { raw, db } = world();
  await answer(db, { answer: 'YES', start: '08:00', end: '15:00' });
  eq('a finish time he did not call hard is not stored as a deadline', row(raw).end_is_hard, 0);
}

console.log('\n== 5-9. hours are never invented ==');
{
  const { raw, db } = world();
  await answer(db, { answer: 'YES' });
  const stored = row(raw);
  eq('5. a yes with no times stores no times — not a template', [stored.requested_start, stored.estimated_end], [null, null]);
  ok('6. and HSF says out loud what it will assume instead',
    /ordinary day/i.test(assumedHoursWords()) && /8:00 AM/.test(assumedHoursWords()) && /5:00 PM/.test(assumedHoursWords()),
    assumedHoursWords());

  const v = await driverDayView(db, 'drv_1', DAY, { today: TODAY });
  ok('7. his own screen carries that sentence while the hours are missing', !!v.assumed_hours, v.assumed_hours);

  /* THE SENTENCE IS THE PLANNER'S, NOT A GUESS. Whatever the app tells him must be the day the
     optimizer would actually build, so this reads the planner's own input. */
  const built = buildOptInput({
    orders: [], drivers: [{ id: 'drv_1', display_name: 'Lowell Reed' }],
    trucks: [{ id: 'trk_1', driver_id: 'drv_1', active: 1, capacity_juniors: 2, capacity_evidence: 'OBSERVED' }],
    availability: [{ driver_id: 'drv_1', response: 'YES', requested_start: null, estimated_end: null }],
    standards: null, loadPoint: null, assumptions: defaultAssumptions(), matrix: null, judgements: []
  });
  const d = (built.drivers || [])[0] || {};
  eq('8. and it matches the window the planner really uses for a yes with no hours',
    [d.availableStart, d.availableEnd], [8 * 60, 17 * 60]);

  const { db: db2, raw: raw2 } = world();
  await recordDriverAnswer(db2, { driverId: 'drv_1', date: DAY, today: TODAY, answer: 'YES', start: '09:00' });
  const only = row(raw2);
  eq('9. a start with no finish stores the start and leaves the finish empty',
    [only.requested_start, only.estimated_end], ['09:00', null]);
}

console.log('\n== 10-13. what the app refuses, and what it records anyway ==');
{
  const { db } = world();
  const refused = async (fields) => {
    try { await answer(db, fields); return null; } catch (e) { return e instanceof DriverAvailabilityError ? e.code : 'WRONG_ERROR'; }
  };
  eq('10. a finish before the start is refused', await refused({ answer: 'YES', start: '14:00', end: '09:00' }), 'BAD_HOURS');
  eq('11. a time this cannot read is refused rather than quietly dropped',
    await refused({ answer: 'YES', start: 'half eight' }), 'BAD_TIME');
  eq('12. a day that is over cannot be answered for',
    await recordDriverAnswer(db, { driverId: 'drv_1', date: '2031-05-10', today: TODAY, answer: 'YES' })
      .then(() => null).catch((e) => e.code), 'DAY_IS_PAST');
  eq('    and a day past the planning horizon cannot either',
    await recordDriverAnswer(db, { driverId: 'drv_1', date: addDays(TODAY, HORIZON_DAYS + 1), today: TODAY, answer: 'YES' })
      .then(() => null).catch((e) => e.code), 'TOO_FAR_OUT');
  eq('13. a nonsense answer is refused', await refused({ answer: 'PROBABLY' }), 'BAD_ANSWER');
}

console.log('\n== 14-16. Colby: one delivery around seven, and the 7 PM barn rule ==');
{
  const { raw, db } = world();
  /* The owner's own example. Colby can only start in the evening. */
  const r = await recordDriverAnswer(db, { driverId: 'drv_2', date: DAY, today: TODAY,
    answer: 'YES', start: '18:30', end: '19:30' });
  const stored = row(raw, 'drv_2');
  eq('14. his answer is recorded exactly as he gave it, never clipped into range',
    [stored.requested_start, stored.estimated_end], ['18:30', '19:30']);
  ok('15. and he is told why HSF cannot build a route around it, in the owner’s own reason',
    /back at the barn by 7:00 PM/.test(r.hours || ''), r.hours);
  ok('    the sentence does not refuse him or pretend it is his fault',
    !/cannot work|not allowed|rejected/i.test(r.hours || ''), r.hours);

  /* AND THE RULE ITSELF IS THE PLANNER'S, NOT A NUMBER THIS FILE OWNS. */
  eq('16. the 7 PM rule is unchanged and still comes from the planner',
    defaultAssumptions().dayLatestReturnMin, 19 * 60);
}

console.log('\n== 17-20. Lowell: could work is not will work ==');
{
  /* Lowell is free most of the day and has not been offered anything. Two different soft answers:
     "yes, I could work" and "I'm not sure" must not collapse into one another. */
  const { raw, db } = world();
  await answer(db, { answer: 'YES', start: '08:00', end: '16:00', note: 'Free most of the day.' });
  const free = row(raw);
  eq('17. "I could work" is stored as available, never promoted to a booking',
    [free.response, free.soft_level], ['MAYBE', 'AVAILABLE']);
  eq('18. and it is ranked as somebody worth asking', statusOf(free), 'SOFT_AVAILABLE');

  await answer(db, { answer: 'MAYBE' });
  const unsure = row(raw);
  eq('19. "I’m not sure" stays not sure, and is not read as availability',
    [unsure.response, unsure.soft_level, statusOf(unsure)], ['MAYBE', 'UNSURE', 'UNSURE']);
  ok('    neither of them holds accepted work', !free.commit_offer_id && !unsure.commit_offer_id);

  /* THE PROHIBITION, PINNED AT THE SOURCE. The confirmed crew is response = 'YES' and nothing
     else. If this ever widens, a soft-available teenager gets put on a route he never agreed to,
     and the first he hears of it is a text on Saturday morning. */
  const src = (await import('node:fs')).readFileSync(
    new URL('../../functions/_lib/day-inputs.mjs', import.meta.url), 'utf8');
  ok('20. the planner’s roster still admits only a YES',
    /availAll\.filter\(\(a\) => a\.response === 'YES'\)/.test(src),
    (src.match(/availAll\.filter[^\n]*/) || [])[0]);
}

console.log('\n== 21-24. breaking a commitment is allowed, and never quiet ==');
{
  const { raw, db } = world();
  offerHim(raw);
  await answer(db, { answer: 'YES' });          /* accepted work, not just availability */
  const before = await driverDayView(db, 'drv_1', DAY, { today: TODAY });
  ok('21. while he is down as working, his screen says so before he changes anything',
    before.committed && /down as working/i.test(before.changing_means || ''), before.changing_means);

  const r = await answer(db, { answer: 'NO' });
  eq('22. he is allowed to change his mind', row(raw).response, 'NO');
  ok('23. and the change is named rather than inferred', r.commitment_changed === true, r.commitment_changed);
  const card = raw.prepare(
    `SELECT * FROM operator_obligations WHERE type = 'DRIVER_COMMITMENT_CHANGED' AND completed_at IS NULL`).get();
  ok('    a card is raised for the people running the day', !!card, card ? card.summary : null);

  eq('24. and his own no clears the window he had given — a withdrawn shift is not a window',
    [row(raw).requested_start, row(raw).estimated_end, row(raw).end_is_hard], [null, null, 0]);
  eq('    the accepted offer no longer binds him', row(raw).commit_offer_id, null);
}

console.log('\n== 25-27. the route and the answer disagreeing ==');
{
  const { raw, db } = world();
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_1', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_1', route_id: 'rte_1', order_id: 'ord_1', stop_sequence: 0,
    status: 'PENDING', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  await answer(db, { answer: 'YES' });
  const on = await driverDayView(db, 'drv_1', DAY, { today: TODAY });
  eq('25. a driver on the route reads as on the route', on.status, 'ASSIGNED');

  await answer(db, { answer: 'NO' });
  const off = await driverDayView(db, 'drv_1', DAY, { today: TODAY });
  eq('26. once he says he can’t, his own screen does not tell him he is on the route',
    off.conflict, 'SAID_NO_BUT_STILL_ON_THE_ROUTE');
  ok('    it says both facts, and what to do about it',
    /still on the route/i.test(off.status_words || '') && /tell Lyle/i.test(off.changing_means || ''),
    [off.status_words, off.changing_means]);
  /* NOTHING HERE TAKES HIM OFF A ROUTE. A phone does not get to rewrite an approved day. */
  eq('27. the route is untouched', raw.prepare(`SELECT status FROM routes WHERE id = 'rte_1'`).get().status, 'APPROVED');
}

console.log('\n== 28-30. which days he is asked about ==');
{
  const { raw, db } = world();
  const days = await answerableDays(db, { today: TODAY });
  ok('28. a day HSF has booked work on is answerable', days.includes(DAY), days);
  ok('29. and no calendar is invented around it', days.length === 1, days);

  ins(raw, 'orders', { id: 'ord_old', customer_name: 'Past Person', canonical_key: 'ord_old',
    amount_due_cents: 100, order_status: 'NEW', planned_date: '2031-05-03', requested_date: '2031-05-03',
    pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ok('30. a day that has already gone is not offered',
    !(await answerableDays(db, { today: TODAY })).includes('2031-05-03'));

  /* THE 2027 ROWS (LC1.1). Production carries eighteen PENDING availability rows on a Thursday a
     year out, from a typed year nobody caught. They must never appear on a driver's phone as a
     day to answer about, and they do not: the horizon bounds this query, so a round on a day HSF
     is not planning is invisible here exactly as it is invisible everywhere else. */
  const wayOut = addDays(TODAY, HORIZON_DAYS + 300);
  ins(raw, 'driver_availability', { id: 'avl_stale', driver_id: 'drv_1', delivery_date: wayOut,
    response: 'PENDING', requested_start: '08:00', estimated_end: '15:00', end_is_hard: 0,
    source: 'GROUP_CHAT', created_at: TS, updated_at: TS });
  ok('30b. a stale round a year out is not a day he is asked about',
    !(await answerableDays(db, { today: TODAY })).includes(wayOut), wayOut);
}

console.log('\n== 31-33. the small readers ==');
{
  eq('31. a blank time is "he said nothing", not an error', readTime(''), { ok: true, value: null });
  eq('    and a real time is normalised', readTime('9:05').value, '09:05');
  ok('32. an unreadable time is an error, never a silent null', readTime('nineish').ok === false);
  /* ST1 (owner rule 2026-09-27): a finish he gave is kept with the planner's grace — a small overrun
     is still fine, a four-hour one is not. The words carry the planner's own constant. */
  ok('33. an ordinary finish is kept with a small grace, in the planner\'s own number',
    new RegExp('not plan you more than ' + ACCEPTED_GRACE_MIN + ' minutes past it').test(hoursNote({ start: '08:00', end: '15:00' }).says || ''),
    hoursNote({ start: '08:00', end: '15:00' }).says);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
