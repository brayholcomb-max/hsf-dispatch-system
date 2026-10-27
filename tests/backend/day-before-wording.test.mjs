/* THE FRIDAY TEXT'S WORDS (owner-review-train-3, C1 and C2, 2026-10-09; Lyle's style, day-before-style-1, 2026-10-16).

   C1  every day-before text carries "This could change, and we'll let you know if it does." before the thanks (ON since
       the owner's own wording, 2026-10-16), and the change follow-up has a wording for each thing that can change:
       the time or driver, the DAY, or the delivery being off.
   C2  a customer whose window has a hole in it (an appointment) hears "after it" / "before it".

   Pure functions, no server. */

import { dayBeforeRouteText, dayBeforeUpdateText, appointmentGap, promiseWindow, materialChanges,
         updateKind, FRIDAY_CHANGE_LINE } from '../../functions/_lib/day-before.mjs';
import { parseSentWindow } from '../../functions/_lib/sent-window.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
/* pay-wood-1 (owner 2026-10-25): a text that says what they pay says we prefer cash (cash-first-1, 2026-10-27), on its own line before the final
   thanks. The owner's wording checks below compare the words around it (noZ); zelle-check.test.mjs holds the line itself. */
/* cash-first-1 (owner 2026-10-27): the payment line every confirmation and day-before text carries is cash first. */
const ZELLE_LINE_T = 'We prefer cash, paid to your driver once it\'s delivered.';
const noZ = (t) => typeof t === 'string' ? t.split('\n\n' + ZELLE_LINE_T + '\n\n').join(' ').split('\n\n' + ZELLE_LINE_T).join('') : t;
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), noZ(a) === noZ(b), { expected: b }); }
const EM = /[\u2014\u2013]/;

const LINE = 'This could change, and we\'ll let you know if it does.';
eq('the line is the owner\'s words', FRIDAY_CHANGE_LINE.text, LINE);
eq('and it is ON (owner 2026-10-16)', FRIDAY_CHANGE_LINE.enabled, true);
const ON = { ...FRIDAY_CHANGE_LINE, enabled: true };
const OFF = { ...FRIDAY_CHANGE_LINE, enabled: false };

const base = { customerName: 'Lyllingham, Colin', customerTitle: 'Mr.', driverFirstName: 'Lowell', when: 'tomorrow' };
const lyle = 'OPERATOR';

console.log('\n== C1: a plain-window customer, exactly, with the change line ON (the default) and OFF ==');
{
  const args = { ...base, customerName: 'Colin Lyllingham', rangeStart: 480, rangeEnd: 840, actor: lyle, what: '3 Juniors', totalCents: 88500 };
  const on = dayBeforeRouteText(args);
  eq('default (line on): Lyle\'s style, exactly', on,
    'Hi Mr. Lyllingham, this is Lyle with High School Firewood. We\'re looking forward to delivering your 3 Juniors tomorrow, ' +
    'for a total of $885. Lowell will be your driver, arriving between 8:00 AM and 2:00 PM, and he\'ll text you an updated ' +
    'arrival time when he leaves with your order. This could change, and we\'ll let you know if it does. Thank you!');
  const off = dayBeforeRouteText({ ...args, changeLine: OFF });
  eq('line off: it is the only difference, and it sat right before the thanks', off, noZ(on).replace(' ' + LINE + ' Thank you!', ' Thank you!'));
  ok('line on: no em dash', !EM.test(on), on);
  ok('line off: the line is absent', !off.includes('This could change'), off);
  eq('the explicit on setting is the default', dayBeforeRouteText({ ...args, changeLine: ON }), on);
  const co = dayBeforeRouteText({ ...args, actor: 'ADMIN' });
  ok('the company voice carries the same line', noZ(co).includes(LINE + ' Thank you!') && /this is High School Firewood\./.test(co), co);
  const bray = dayBeforeRouteText({ ...args, actor: 'BRAY' });
  ok('Bray signs as Bray and the line is the same', /this is Bray with/.test(bray) && bray.includes(LINE), bray);
  eq('a plain customer has no appointment gap', appointmentGap({ commitmentText: '8am-4pm', rangeStart: 480, rangeEnd: 960, notes: null }), null);
  eq('nor one with no commitment at all', appointmentGap({ commitmentText: null, rangeStart: 480, rangeEnd: 960, notes: 'appointment' }), null);
}

console.log('\n== C2: the customer has something from 10 to 11 ==');
const SPLIT = '8:00am-10:00am or 11:00am-6:00pm';
{
  const after = appointmentGap({ commitmentText: SPLIT, rangeStart: 660, rangeEnd: 720, notes: 'Has an appointment 10 to 11, call first' });
  eq('window starting at the end of the gap is AFTER', after && after.side, 'AFTER');
  eq('the gap is 10:00 to 11:00', after && (after.gapStart + '-' + after.gapEnd), '600-660');
  eq('"appointment" in the notes says an appointment', after && after.noun, 'an appointment');
  const t = dayBeforeRouteText({ ...base, rangeStart: 660, rangeEnd: 720, actor: lyle, gap: after, what: 'Junior', totalCents: 29500 });
  eq('appointment, after the gap, exactly', t,
    'Hi Mr. Lyllingham, this is Lyle with High School Firewood. We\'re looking forward to delivering your Junior tomorrow, for a total of $295. ' +
    'Lowell will be your driver. We know you have an appointment from 10:00 AM to 11:00 AM, so we will make sure to get there after it, between 11:00 AM and 12:00 PM. ' +
    'He\'ll text you an updated arrival time when he leaves with your order. ' +
    LINE + ' Thank you!');
  const tOff = dayBeforeRouteText({ ...base, rangeStart: 660, rangeEnd: 720, actor: lyle, gap: after, what: 'Junior', totalCents: 29500, changeLine: OFF });
  eq('and with the change line off', tOff, noZ(t).replace(' ' + LINE + ' Thank you!', ' Thank you!'));
  ok('  no em dash', !EM.test(t), t);

  const some = appointmentGap({ commitmentText: SPLIT, rangeStart: 660, rangeEnd: 720, notes: 'gate code 1234' });
  eq('no "appointment" in the notes says something', some && some.noun, 'something');
  const t2 = dayBeforeRouteText({ ...base, rangeStart: 660, rangeEnd: 720, actor: lyle, gap: some });
  ok('the sentence is the owner\'s, word for word',
    t2.includes('We know you have something from 10:00 AM to 11:00 AM, so we will make sure to get there after it, between 11:00 AM and 12:00 PM.'), t2);
  eq('notes that do not exist say something', appointmentGap({ commitmentText: SPLIT, rangeStart: 660, rangeEnd: 720, notes: null }).noun, 'something');
  eq('"Appointments" (any case) counts as the word',
    appointmentGap({ commitmentText: SPLIT, rangeStart: 660, rangeEnd: 720, notes: 'APPOINTMENTS all morning' }).noun, 'an appointment');
  eq('"disappointment" is not the word',
    appointmentGap({ commitmentText: SPLIT, rangeStart: 660, rangeEnd: 720, notes: 'no disappointment please' }).noun, 'something');

  const before = appointmentGap({ commitmentText: SPLIT, rangeStart: 480, rangeEnd: 600, notes: 'appointment' });
  eq('window ending at the start of the gap is BEFORE', before && before.side, 'BEFORE');
  const tb = dayBeforeRouteText({ ...base, rangeStart: 480, rangeEnd: 600, actor: lyle, gap: before });
  ok('appointment, before the gap',
    tb.includes('We know you have an appointment from 10:00 AM to 11:00 AM, so we will be there before it, between 8:00 AM and 10:00 AM.'), tb);
  ok('  and the rest is the same', tb.endsWith(LINE + ' Thank you!') && !/arriving between/.test(tb), tb);

  eq('a window that straddles the hole says nothing special',
    appointmentGap({ commitmentText: SPLIT, rangeStart: 540, rangeEnd: 720, notes: 'appointment' }), null);

  /* From the plan, end to end: the frozen arrival after the hole is promised from 11:00, and the text reads after it. */
  const w = promiseWindow({ plannedArrivalMin: 11 * 60 + 20, plannedDepartureMin: 11 * 60 + 50, commitmentText: SPLIT });
  eq('the promise starts where the hole ends', w.start, 660);
  const g = appointmentGap({ commitmentText: SPLIT, rangeStart: w.start, rangeEnd: w.end, notes: 'appointment' });
  eq('and is read as AFTER', g && g.side, 'AFTER');
  const wb = promiseWindow({ plannedArrivalMin: 8 * 60 + 30, plannedDepartureMin: 9 * 60, commitmentText: SPLIT });
  const gb = appointmentGap({ commitmentText: SPLIT, rangeStart: wb.start, rangeEnd: wb.end, notes: null });
  eq('an early arrival is BEFORE', gb && gb.side, 'BEFORE');
}

console.log('\n== C2: the sent window is read from the promise, not from their appointment ==');
{
  const gap = appointmentGap({ commitmentText: SPLIT, rangeStart: 660, rangeEnd: 720, notes: 'appointment' });
  const t = dayBeforeRouteText({ ...base, rangeStart: 660, rangeEnd: 720, actor: lyle, gap });
  const w = parseSentWindow(t);
  ok('exactly one window, 11:00 to 12:00', w && !w.ambiguous && w.start === 660 && w.end === 720, w);
  const gb = appointmentGap({ commitmentText: SPLIT, rangeStart: 480, rangeEnd: 600, notes: null });
  const tb = dayBeforeRouteText({ ...base, rangeStart: 480, rangeEnd: 600, actor: lyle, gap: gb });
  const wb = parseSentWindow(tb);
  ok('before the gap, 8:00 to 10:00', wb && !wb.ambiguous && wb.start === 480 && wb.end === 600, wb);
  const plain = parseSentWindow(dayBeforeRouteText({ ...base, rangeStart: 480, rangeEnd: 840, actor: lyle }));
  ok('a plain text still reads 8:00 to 2:00', plain && plain.start === 480 && plain.end === 840, plain);
}

console.log('\n== C1: the follow-up, in the three cases ==');
{
  const time = dayBeforeUpdateText({ ...base, rangeStart: 600, rangeEnd: 690, actor: lyle, kind: 'TIME' });
  eq('the time or driver changed', time,
    'Hi Mr. Lyllingham, this is Lyle with High School Firewood. Quick update on your delivery tomorrow: Lowell is now expected between 10:00 AM and 11:30 AM, ' +
    'and he\'ll text you an updated arrival time when he leaves with your order. Sorry for the change. Please let me know if that creates any issue.');
  eq('the time changed, with what they are getting named', dayBeforeUpdateText({ ...base, rangeStart: 600, rangeEnd: 690, actor: lyle, what: '3 Juniors' }),
    time.replace('your delivery tomorrow', 'your 3 Juniors tomorrow'));
  eq('no kind given is the same text', dayBeforeUpdateText({ ...base, rangeStart: 600, rangeEnd: 690, actor: lyle }), time);

  const day = dayBeforeUpdateText({ ...base, when: 'on Saturday, October 17', rangeStart: 600, rangeEnd: 690, actor: lyle, kind: 'DAY' });
  eq('the day moved', day,
    'Hi Mr. Lyllingham, this is Lyle with High School Firewood. Quick update: we need to move your delivery to Saturday, October 17. Lowell is expected between 10:00 AM and 11:30 AM that day, ' +
    'and he\'ll text you an updated arrival time when he leaves with your order. Sorry for the change. Please let me know if that creates any issue.');
  ok('  it does not say "now expected"', !/now expected/.test(day), day);
  const dayTomorrow = dayBeforeUpdateText({ ...base, when: 'tomorrow', rangeStart: 600, rangeEnd: 690, actor: lyle, kind: 'DAY' });
  ok('  moved to tomorrow reads "to tomorrow"', /move your delivery to tomorrow\./.test(dayTomorrow), dayTomorrow);

  const off = dayBeforeUpdateText({ ...base, rangeStart: null, rangeEnd: null, actor: lyle, kind: 'CANCEL' });
  eq('the delivery is off', off,
    'Hi Mr. Lyllingham, this is Lyle with High School Firewood. Quick update: we are not able to deliver your firewood tomorrow after all. Sorry for the change. Please let me know what day works for you and I\'ll do my best to make it happen.');
  ok('  it states no time and is not "now expected"', !/\d:\d\d/.test(off) && !/now expected/.test(off), off);
  const offCo = dayBeforeUpdateText({ ...base, when: 'on Saturday, October 10', rangeStart: null, rangeEnd: null, actor: 'ADMIN', kind: 'CANCEL' });
  ok('  the company voice says us', /Please let us know what day works for you and we'll do our best to make it happen\./.test(offCo) &&
     /this is High School Firewood\./.test(offCo) && /on Saturday, October 10 after all/.test(offCo), offCo);
  for (const [n, x] of [['time', time], ['day', day], ['cancel', off], ['cancel company', offCo]]) ok('no em dash: ' + n, !EM.test(x), x);
  ok('a text for a last name we do not have is still no text',
    dayBeforeUpdateText({ customerName: '', driverFirstName: 'Lowell', when: 'tomorrow', rangeStart: 600, rangeEnd: 690, actor: lyle, kind: 'DAY' }) === null);
}

console.log('\n== C1: which wording the changes call for, and what raises nothing ==');
{
  const sent = { driver_id: 'd1', driver_first_name: 'Lowell', delivery_date: '2026-10-10', range_start_min: 480, range_end_min: 840, commitment: SPLIT };
  const now = (o) => ({ driver_id: 'd1', driver_first_name: 'Lowell', delivery_date: '2026-10-10', planned_arrival_min: 600, commitment: SPLIT, stop_status: 'PENDING', ...o });
  eq('a stop sliding inside the told window raises nothing', materialChanges(sent, now({ planned_arrival_min: 700 })).length, 0);
  eq('a new driver is a TIME update', updateKind(materialChanges(sent, now({ driver_id: 'd2', driver_first_name: 'Sam' }))), 'TIME');
  eq('an arrival outside the window is a TIME update', updateKind(materialChanges(sent, now({ planned_arrival_min: 900 }))), 'TIME');
  eq('a changed promise is a TIME update', updateKind(materialChanges(sent, now({ commitment: '9am-12pm' }))), 'TIME');
  eq('another day is a DAY update', updateKind(materialChanges(sent, now({ delivery_date: '2026-10-17' }))), 'DAY');
  eq('a cancelled stop is a CANCEL', updateKind(materialChanges(sent, now({ stop_status: 'CANCELED' }))), 'CANCEL');
  eq('a removed stop is a CANCEL', updateKind(materialChanges(sent, now({ stop_status: 'REMOVED' }))), 'CANCEL');
  eq('a cancel outranks a moved day', updateKind(materialChanges(sent, now({ stop_status: 'CANCELED', delivery_date: '2026-10-17' }))), 'CANCEL');
  eq('a stop that is mid-reschedule raises nothing', materialChanges(sent, { ...now({}), driver_id: null, delivery_date: null, planned_arrival_min: null, stop_status: 'RESCHEDULING' }).length, 0);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
