/* AVAILABILITY TRUTH 1 — ONE MEANING OF "CAN THIS DRIVER DRIVE THAT DAY" (2026-10-08).
 *
 * The owner's bug: a driver said "yes" and the Saturday still looked short, because a bare yes had no
 * time in it, so it was read as "not understood" and the planner never counts an answer it cannot plan
 * with; and the word "no" matched inside "no problem". These suites pin the fix at the source, with no
 * server: the free-text rule (a table of phrases), the contract (the stored levels in one function),
 * date-specificity, "a maybe is never planned", "a stated window is respected", and the audit fields.
 *
 *   node tests/backend/availability-truth.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { readAvailability } from '../../functions/_lib/availability-words.mjs';
import { readFreeText, stateOfRow, canonicalOf, windowOfRow, isCanDrive, storedFor, recordAnswer, askText,
         STATES, STORED, SOURCES, DERIVED_FLAGS, AvailabilityError } from '../../functions/_lib/availability-state.mjs';
import { recordOutreach } from '../../functions/_lib/outreach.mjs';
import { recordDriverAnswer } from '../../functions/_lib/driver-availability.mjs';
import { loadInputs } from '../../functions/_lib/day-inputs.mjs';
import { dayFeasibility, feasibilityOf } from '../../functions/_lib/day-feasibility.mjs';
import { buildOptInput, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';

let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* ------------------------------------------------------------------ 1. the free-text rule */
console.log('\n== 1. THE PHRASE TABLE: what a driver says, and what it is saved as ==');
/* [what was said, state, start, end, whole_day] — a CAN_DRIVE window's end is hard whenever it is stated. */
const T = [
  /* the exact bare yeses: the whole day, no hours invented */
  ['yes', 'CAN_DRIVE', null, null, true], ['Yes', 'CAN_DRIVE', null, null, true], ['yes!', 'CAN_DRIVE', null, null, true],
  ['YES!!!', 'CAN_DRIVE', null, null, true], ['yep', 'CAN_DRIVE', null, null, true], ['yeah', 'CAN_DRIVE', null, null, true],
  ['ya', 'CAN_DRIVE', null, null, true], ['sure', 'CAN_DRIVE', null, null, true], ['ok', 'CAN_DRIVE', null, null, true],
  ['Okay.', 'CAN_DRIVE', null, null, true], ['yes sir', 'CAN_DRIVE', null, null, true], ['i can drive', 'CAN_DRIVE', null, null, true],
  ['I can', 'CAN_DRIVE', null, null, true], ["i'm in", 'CAN_DRIVE', null, null, true], ['im in', 'CAN_DRIVE', null, null, true],
  ['Count me in', 'CAN_DRIVE', null, null, true], ['all day', 'CAN_DRIVE', null, null, true], ['yes all day', 'CAN_DRIVE', null, null, true],
  ['  yes  ', 'CAN_DRIVE', null, null, true], ['yes, no problem', 'CAN_DRIVE', null, null, true], ['yes no worries', 'CAN_DRIVE', null, null, true],
  ['yes i can drive saturday', 'CAN_DRIVE', null, null, true],
  /* a stated window: LIMITED, the end is hard, never the whole day */
  ['7-1', 'CAN_DRIVE', '07:00', '13:00', false], ['until noon', 'CAN_DRIVE', null, '12:00', false], ['after 11', 'CAN_DRIVE', '11:00', null, false],
  ['only until noon', 'CAN_DRIVE', null, '12:00', false], ['yes after 11', 'CAN_DRIVE', '11:00', null, false],
  ['yes 8-12', 'CAN_DRIVE', '08:00', '12:00', false], ['7-12', 'CAN_DRIVE', '07:00', '12:00', false], ['8am to 2pm', 'CAN_DRIVE', '08:00', '14:00', false],
  ['yes but i have to be done by 3', 'CAN_DRIVE', null, '15:00', false], ['after 1', 'CAN_DRIVE', '13:00', null, false],
  /* a hedge is a MAYBE, even with a time on it */
  ['maybe', 'MAYBE', null, null, false], ['probably', 'MAYBE', null, null, false], ['probably after 11', 'MAYBE', '11:00', null, false],
  ['should be able to', 'MAYBE', null, null, false], ['I think so', 'MAYBE', null, null, false], ['might be able to', 'MAYBE', null, null, false],
  ['depends', 'MAYBE', null, null, false], ['not sure', 'MAYBE', null, null, false], ['let you know', 'MAYBE', null, null, false],
  ['maybe 7-12', 'MAYBE', '07:00', '12:00', false], ['yes if my mom lets me, not sure', 'MAYBE', null, null, false],
  ['maybe after football', 'MAYBE', null, null, false],
  /* a clear no */
  ['no', 'CANNOT_DRIVE', null, null, false], ['No.', 'CANNOT_DRIVE', null, null, false], ['nope', 'CANNOT_DRIVE', null, null, false],
  ["can't", 'CANNOT_DRIVE', null, null, false], ['cannot', 'CANNOT_DRIVE', null, null, false], ['not available', 'CANNOT_DRIVE', null, null, false],
  ['busy', 'CANNOT_DRIVE', null, null, false], ['out of town', 'CANNOT_DRIVE', null, null, false], ['no sorry', 'CANNOT_DRIVE', null, null, false],
  ["no, I can't this week", 'CANNOT_DRIVE', null, null, false], ["sorry can't make it", 'CANNOT_DRIVE', null, null, false],
  /* "no" inside a yes is not a no, and a yes with a limit on it is a question, not a refusal */
  ['no problem', 'MAYBE', null, null, false], ['no worries', 'MAYBE', null, null, false], ['I have no idea', 'MAYBE', null, null, false],
  ["can't before 11", 'MAYBE', null, '11:00', false], ["yes but can't after 3", 'MAYBE', '15:00', null, false],
  /* a time that could be morning or evening is asked, not guessed */
  ['after 8', 'MAYBE', '08:00', null, false], ['one delivery around 7', 'MAYBE', '06:30', '07:30', false],
  /* something nobody can read is saved with its words, as a maybe */
  ['hmm', 'MAYBE', null, null, false], ['what time', 'MAYBE', null, null, false]
];
ok('the table has at least 40 phrases (it has ' + T.length + ')', T.length >= 40);
for (const [said, state, s, e, whole] of T) {
  const r = readFreeText(said);
  const win = r.window;
  const good = r.state === state && (win.start || null) === s && (win.end || null) === e && !!win.whole_day === whole;
  ok('"' + said + '" → ' + state + (s || e ? ' ' + (s || '') + '-' + (e || '') : '') + (whole ? ' all day' : ''), good, { state: r.state, win });
}
{
  const hard = readFreeText('7-1');
  ok('a stated end is a hard end', hard.window.end_is_hard === true);
  ok('an ambiguous am/pm is flagged for a question (not guessed)', readFreeText('after 8').needs_am_pm === true && readFreeText('after 8').understood === false);
  ok('"after 11" is not ambiguous (a start at 11 PM is past the barn rule)', readFreeText('after 11').needs_am_pm === false);
  ok('"Saved as" words are shown for the screen', readFreeText('yes').saved_as === 'CAN DRIVE, all day' &&
    /^CAN DRIVE, .*7:00 AM to 1:00 PM/.test(readFreeText('7-1').saved_as) && readFreeText('no').saved_as === 'CAN’T DRIVE' &&
    /^MAYBE/.test(readFreeText('maybe').saved_as), [readFreeText('yes').saved_as, readFreeText('7-1').saved_as]);
  ok('the old reader agrees on the root cause: a bare yes is understood, and "yes, no problem" is not a no',
    readAvailability('yes').understood === true && readAvailability('yes').level === 'AVAILABLE' &&
    readAvailability('yes, no problem').level === 'AVAILABLE');
  ok('no em dash anywhere in what the owner is shown', !/—/.test(JSON.stringify(T.map(([t]) => readFreeText(t).saved_as)) + askText({ name: 'A', date: '2031-05-17' })));
}

/* ------------------------------------------------------------------ 2. the contract mapping */
console.log('\n== 2. THE CONTRACT: stored levels → five states, in one function ==');
{
  eq('the states are exactly these five', STATES, ['NOT_ASKED', 'ASKED', 'CAN_DRIVE', 'CANNOT_DRIVE', 'MAYBE']);
  eq('committed, selected and assigned are derived, never typed', DERIVED_FLAGS, ['COMMITTED', 'SELECTED', 'ASSIGNED']);
  eq('sources', SOURCES, ['OWNER', 'DRIVER_APP', 'IMPORTED_MESSAGE']);
  const m = (row, o) => stateOfRow(row, o);
  eq('no row → NOT_ASKED', m(null), 'NOT_ASKED');
  eq('no row, but the owner tapped I SENT IT → ASKED', m(null, { asked: true }), 'ASKED');
  eq('PENDING (the group round) → ASKED', m({ response: 'PENDING' }), 'ASKED');
  eq('NOT_ASKED stored → NOT_ASKED', m({ response: 'NOT_ASKED' }), 'NOT_ASKED');
  eq('YES → CAN_DRIVE', m({ response: 'YES' }), 'CAN_DRIVE');
  eq('NO → CANNOT_DRIVE', m({ response: 'NO' }), 'CANNOT_DRIVE');
  eq('MAYBE (soft AVAILABLE) → MAYBE, shown, never planned', m({ response: 'MAYBE', soft_level: 'AVAILABLE' }), 'MAYBE');
  eq('MAYBE (UNSURE) → MAYBE', m({ response: 'MAYBE', soft_level: 'UNSURE' }), 'MAYBE');
  eq('an arbitrary string is not planning truth: "yes" lower case → NOT_ASKED', m({ response: 'yes' }), 'NOT_ASKED');
  eq('  "Y" → NOT_ASKED', m({ response: 'Y' }), 'NOT_ASKED');
  eq('  "AVAILABLE" → NOT_ASKED', m({ response: 'AVAILABLE' }), 'NOT_ASKED');
  eq('  "COMMITTED" cannot be typed as an answer', m({ response: 'COMMITTED' }), 'NOT_ASKED');
  ok('only the exact stored YES plans', isCanDrive({ response: 'YES' }) && !isCanDrive({ response: 'yes' }) && !isCanDrive({ response: 'MAYBE', soft_level: 'AVAILABLE' }) &&
     !isCanDrive({ response: 'PENDING' }) && !isCanDrive(null));
  eq('CAN_DRIVE stores YES, CANNOT_DRIVE stores NO', [STORED.CAN_DRIVE, STORED.CANNOT_DRIVE], ['YES', 'NO']);
  eq('a CAN_DRIVE with no window is the whole day and clears old hours', ((f) => [f.response, f.requested_start, f.estimated_end, f.end_is_hard])(storedFor('CAN_DRIVE', { whole_day: true })), ['YES', null, null, 0]);
  eq('a CANNOT_DRIVE carries no hours even if some were given', ((f) => [f.response, f.requested_start, f.estimated_end])(storedFor('CANNOT_DRIVE', { start: '09:00', end: '14:00' })), ['NO', null, null]);
  let threw = null; try { storedFor('COMMITTED', {}); } catch (e) { threw = e.message; }
  ok('COMMITTED is not an answer a person can type', !!threw, threw);
  const w = windowOfRow({ response: 'YES', requested_start: '09:00', estimated_end: '14:00', end_is_hard: 1, end_basis: 'STATED' });
  eq('a CAN_DRIVE window in the contract shape', [w.whole_day, w.start, w.end, w.end_is_hard], [false, '09:00', '14:00', true]);
  const w2 = windowOfRow({ response: 'YES', requested_start: null, estimated_end: '15:00', end_is_hard: 0, end_basis: null });
  eq('an end HSF wrote itself is an estimate, not a bound: still the whole day', [w2.whole_day, w2.end, w2.end_estimate], [true, null, '15:00']);
  const c = canonicalOf({ response: 'YES', commit_offer_id: 'dox_1', source: 'GROUP_CHAT' });
  ok('committed is derived from an accepted offer, and a legacy source is mapped', c.committed === true && c.response_source === 'IMPORTED_MESSAGE', c);
}

/* ------------------------------------------------------------------ the world */
const ts = '2031-05-01T12:00:00.000Z', TODAY = '2031-05-12';
const D1 = '2031-05-17', D2 = '2031-05-24';
function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_t', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  let seq = 0;
  const driver = (name, cap = 3.0) => { const id = 'drv_t' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
    ins(raw, 'trucks', { id: 'trk_t' + seq, driver_id: id, name: 'Truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
      model_planning_je: cap, make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
    return id; };
  const order = (date, window, name) => { const id = 'ord_t' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k' + id, customer_name: name || 'Cust ' + seq, address: seq + ' Oak St, Cumming, GA',
      package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: date, planned_date: date,
      time_window: window, time_commitment: window, amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION', revision: 1, pre_cutover: 0 });
    ins(raw, 'order_items', { id: 'oi_t' + seq, order_id: id, seq: 1, package: 'JUNIOR', quantity: 1, created_at: ts, updated_at: ts });
    return id; };
  return { raw, db, driver, order };
}
const row = (raw, d, date) => raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(d, date) || null;
const say = (db, driver, date, text, extra = {}) => recordOutreach(db, { date, driver_id: driver, action: 'answer', said: text, today: TODAY, ...extra });

/* ------------------------------------------------------------------ 3. the owner's bug, end to end */
console.log('\n== 3. THE OWNER’S BUG: a driver says yes, and the day counts him ==');
{
  const { raw, db, driver, order } = world();
  const lowell = driver('Lowell Hargrove'), bowman = driver('Bowman Jolliffe');
  order(D1, '9:00am-1:00pm'); order(D1, '9:00am-1:00pm');
  let inp = await loadInputs(db, D1);
  eq('before anyone answers, nobody is planned with', inp.availability.length, 0);
  const r1 = await say(db, lowell, D1, 'yes');
  eq('a bare "yes" is saved as CAN DRIVE, all day', [r1.state, r1.saved_as], ['CAN_DRIVE', 'CAN DRIVE, all day']);
  eq('  the stored row is the planner’s YES, with no invented hours', ((x) => [x.response, x.requested_start, x.estimated_end, x.soft_level])(row(raw, lowell, D1)), ['YES', null, null, null]);
  inp = await loadInputs(db, D1);
  eq('  and the planner now counts him', inp.availability.map((a) => a.driver_id), [lowell]);
  const r2 = await say(db, bowman, D1, 'yes, no problem');
  eq('"yes, no problem" is a yes, not a no', r2.state, 'CAN_DRIVE');
  const r3 = await say(db, bowman, D1, 'no problem');
  eq('and "no problem" on its own is a question, never a no', [r3.state, row(raw, bowman, D1).response], ['MAYBE', 'MAYBE']);
  eq('  the words are kept', row(raw, bowman, D1).note, 'no problem');
}

/* ------------------------------------------------------------------ 4. date-specific */
console.log('\n== 4. DATE-SPECIFIC: an answer for one day is never an answer for another ==');
{
  const { raw, db, driver, order } = world();
  const lowell = driver('Lowell Hargrove');
  order(D1, null); order(D2, null);
  await say(db, lowell, D1, 'yes');
  const a = await loadInputs(db, D1), b = await loadInputs(db, D2);
  eq('D1 plans him', a.availability.map((x) => x.driver_id), [lowell]);
  eq('D2 does not', b.availability.map((x) => x.driver_id), []);
  eq('his state on D2 is NOT_ASKED', stateOfRow(row(raw, lowell, D2)), 'NOT_ASKED');
  await say(db, lowell, D2, 'no');
  eq('a no for D2 leaves D1 alone', [stateOfRow(row(raw, lowell, D1)), stateOfRow(row(raw, lowell, D2))], ['CAN_DRIVE', 'CANNOT_DRIVE']);
  eq('exactly one row per driver per day', raw.prepare(`SELECT COUNT(*) AS n FROM driver_availability WHERE driver_id = ?`).get(lowell).n, 2);
}

/* ------------------------------------------------------------------ 5. a maybe is never planned */
console.log('\n== 5. A MAYBE IS SHOWN, NEVER PLANNED ==');
{
  const { raw, db, driver, order } = world();
  const lowell = driver('Lowell Hargrove'), bowman = driver('Bowman Jolliffe'), cole = driver('Cole Reed');
  order(D1, null);
  await say(db, lowell, D1, 'probably');
  await say(db, bowman, D1, 'maybe 8-12');
  await say(db, cole, D1, 'should be able to');
  const inp = await loadInputs(db, D1);
  eq('the planner’s roster is empty', inp.availability.length + inp.planDrivers.length, 0);
  eq('all three are MAYBE', [lowell, bowman, cole].map((d) => stateOfRow(row(raw, d, D1))), ['MAYBE', 'MAYBE', 'MAYBE']);
  const f = await dayFeasibility(db, D1);
  ok('and the feasibility floor does not count them: nobody can drive', f.state === 'NOT_ENOUGH_CAPACITY' && f.numbers.can_drive === 0, f);
  await say(db, lowell, D1, 'yes');
  const f2 = await dayFeasibility(db, D1);
  ok('the moment one says yes he counts', f2.numbers.can_drive === 1 && f2.state === 'READY_TO_PLAN', f2.line);
}

/* ------------------------------------------------------------------ 6. the window is respected */
console.log('\n== 6. A CAN_DRIVE WINDOW BINDS THE PLANNER ==');
{
  const { raw, db, driver, order } = world();
  const lowell = driver('Lowell Hargrove'), bowman = driver('Bowman Jolliffe'), cole = driver('Cole Reed');
  order(D1, null);
  await say(db, lowell, D1, '7-12');
  await say(db, bowman, D1, 'until noon');
  await say(db, cole, D1, 'yes');
  const inp = await loadInputs(db, D1);
  const opt = buildOptInput({ orders: inp.orders, drivers: inp.planDrivers, trucks: inp.trucks, availability: inp.availability,
    standards: inp.std, loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions() });
  const by = new Map(opt.drivers.map((d) => [d.driverId, d]));
  eq('"7-12": 7:00 to 12:00, a hard end', [by.get(lowell).availableStart, by.get(lowell).availableEnd, by.get(lowell).availableEndIsHard], [420, 720, true]);
  eq('"until noon": the assumed start, a hard end at 12:00', [by.get(bowman).availableStart, by.get(bowman).availableEnd, by.get(bowman).availableEndIsHard], [480, 720, true]);
  eq('"yes": the ordinary day, and the end is soft (an assumption, not his word)', [by.get(cole).availableStart, by.get(cole).availableEnd, by.get(cole).availableEndIsHard], [480, 1020, false]);
}

/* ------------------------------------------------------------------ 7. the audit fields */
console.log('\n== 7. AUDIT: who said it, in what words, when asked, and who changed it ==');
{
  const { raw, db, driver } = world();
  const lowell = driver('Lowell Hargrove');
  /* The owner taps I SENT IT on the ask. */
  await recordOutreach(db, { date: D1, driver_id: lowell, action: 'copied', kind: 'SOFT_ASK', today: TODAY });
  const copied = raw.prepare(`SELECT * FROM driver_outreach WHERE driver_id = ?`).get(lowell);
  ok('copying the ask records COPIED, not asked', copied.state === 'COPIED' && copied.sent_at === null, copied);
  await recordOutreach(db, { date: D1, driver_id: lowell, action: 'sent', kind: 'SOFT_ASK', today: TODAY });
  const sent = raw.prepare(`SELECT * FROM driver_outreach WHERE driver_id = ?`).get(lowell);
  ok('I SENT IT records SENT with the time the owner said it', sent.state === 'SENT' && !!sent.sent_at, sent);
  /* The driver answers on his own phone. */
  await recordDriverAnswer(db, { driverId: lowell, date: D1, answer: 'YES', start: '09:00', end: '14:00', end_is_hard: true, note: 'after practice is fine', today: TODAY });
  let r = row(raw, lowell, D1);
  eq('the driver’s own answer: source, words, hours', [r.response_source, r.response_text, r.requested_start, r.estimated_end], ['DRIVER_APP', 'after practice is fine', '09:00', '14:00']);
  ok('  responded_at is set, asked_at is the owner’s I SENT IT time', !!r.responded_at && r.asked_at === sent.sent_at, [r.responded_at, r.asked_at, sent.sent_at]);
  eq('  and it is not an override', [r.override, r.override_reason, r.override_prior], [0, null, null]);
  eq('  the ask he answered is closed', raw.prepare(`SELECT state FROM driver_outreach WHERE driver_id = ?`).get(lowell).state, 'ANSWERED');
  /* The owner changes what the driver told HSF. */
  await recordOutreach(db, { date: D1, driver_id: lowell, action: 'answer', answer: 'NO', today: TODAY });
  r = row(raw, lowell, D1);
  eq('the owner changing it: source OWNER, and an override', [r.response, r.response_source, r.override], ['NO', 'OWNER', 1]);
  const prior = JSON.parse(r.override_prior);
  eq('  what the driver had said is kept', [prior.state, prior.text, prior.window.start, prior.window.end], ['CAN_DRIVE', 'after practice is fine', '09:00', '14:00']);
  eq('  an optional reason is optional', r.override_reason, null);
  await recordAnswer(db, { date: D1, driverId: lowell, state: 'CAN_DRIVE', window: { whole_day: true }, source: 'OWNER', reason: 'called him, he is free' });
  r = row(raw, lowell, D1);
  eq('  a later owner change keeps the override and takes a reason', [r.override, r.override_reason, JSON.parse(r.override_prior).state], [1, 'called him, he is free', 'CAN_DRIVE']);
  await recordDriverAnswer(db, { driverId: lowell, date: D1, answer: 'YES', today: TODAY });
  r = row(raw, lowell, D1);
  eq('  the driver speaking again makes it his answer again', [r.response_source, r.override, r.override_prior], ['DRIVER_APP', 0, null]);
  ok('  an override is in the audit log', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'AVAILABILITY_OVERRIDE'`).get().n >= 2);
  /* The owner relays a message. */
  await say(db, lowell, D1, 'I can do 8-12');
  r = row(raw, lowell, D1);
  eq('words the owner relays are IMPORTED_MESSAGE, kept as given', [r.response_source, r.response_text, r.requested_start, r.estimated_end], ['IMPORTED_MESSAGE', 'I can do 8-12', '08:00', '12:00']);
  /* Never invent delivery confirmation. */
  const x = world();
  const lg = x.driver('Lowell Hargrove');
  await recordOutreach(x.db, { date: D1, driver_id: lg, action: 'copied', kind: 'SOFT_ASK', today: TODAY });
  await recordOutreach(x.db, { date: D1, driver_id: lg, action: 'answer', answer: 'YES', today: TODAY });
  ok('an answer with no I SENT IT has no asked_at: HSF never invents one', row(x.raw, lg, D1).asked_at === null, row(x.raw, lg, D1).asked_at);
  /* An identical re-tap changes nothing. */
  const before = JSON.stringify(row(x.raw, lg, D1));
  await recordAnswer(x.db, { date: D1, driverId: lg, state: 'CAN_DRIVE', window: { whole_day: true }, source: 'OWNER' });
  eq('an identical answer changes nothing at all', JSON.stringify(row(x.raw, lg, D1)), before);
  let bad = null; try { await recordAnswer(x.db, { date: D1, driverId: lg, state: 'CAN_DRIVE', source: 'ROBOT' }); } catch (e) { bad = e.code; }
  eq('an unknown source is refused', bad, 'BAD_SOURCE');
}

/* ------------------------------------------------------------------ 8. the feasibility floor, pure */
console.log('\n== 8. FEASIBILITY: what is short, in words, from the planner’s own numbers ==');
{
  const A = defaultAssumptions();
  const stop = (je, extra = {}) => ({ juniorEquivalent: je, serviceMinutes: 20, hardIntervals: null, hardStart: null, hardEnd: null, customerName: 'Marla', ...extra });
  const drv = (id, cap, s = 480, e = 1020, hard = false) => ({ driverId: id, capacityJuniors: cap, availableStart: s, availableEnd: e, availableEndIsHard: hard });
  eq('no deliveries', feasibilityOf({ stops: [], drivers: [] }).state, 'NO_DELIVERIES');
  let f = feasibilityOf({ stops: [stop(1), stop(1)], drivers: [], assumptions: A });
  ok('deliveries and nobody who can drive', f.state === 'NOT_ENOUGH_CAPACITY' && f.short[0].kind === 'NO_DRIVER' && /Nobody has said they can drive/.test(f.line), f.line);
  f = feasibilityOf({ stops: [stop(1)], drivers: [], unplanned: [{ driver_id: 'x', name: 'X' }], assumptions: A });
  ok('a yes with no truck HSF can plan is named, not counted', f.short[0].kind === 'NO_TRUCK' && /truck size/.test(f.line), f.line);
  f = feasibilityOf({ stops: [stop(1), stop(1)], drivers: [drv('a', 3)], assumptions: A });
  ok('two small deliveries, one driver: READY TO PLAN', f.state === 'READY_TO_PLAN' && /^READY TO PLAN/.test(f.line), f.line);
  f = feasibilityOf({ stops: Array.from({ length: 40 }, () => stop(3)), drivers: [drv('a', 3, 480, 600, true)], assumptions: A });
  ok('forty full loads, one driver for two hours: loads and hours are what is short, in numbers',
    f.state === 'NOT_ENOUGH_CAPACITY' && f.short.some((s) => s.kind === 'LOADS' && /at least 40 truckloads/.test(s.says)) && f.short.some((s) => s.kind === 'HOURS'), f.short.map((s) => s.says));
  const win = [{ start: 8 * 60, end: 11 * 60 }];
  f = feasibilityOf({ stops: [stop(1, { hardIntervals: win, hardStart: 480, hardEnd: 660, customerName: 'Dana' })], drivers: [drv('a', 3, 12 * 60)], assumptions: A });
  ok('an 8 to 11 promise with the only driver free from noon: NOT ENOUGH, and it says whose and when',
    f.state === 'NOT_ENOUGH_CAPACITY' && f.short[0].kind === 'WINDOW' && /Dana/.test(f.short[0].says) && /8:00 AM to 11:00 AM/.test(f.short[0].says), f.line);
  f = feasibilityOf({ stops: [stop(1, { hardIntervals: win, hardStart: 480, hardEnd: 660 })], drivers: [drv('a', 3, 10 * 60 + 40)], assumptions: A });
  ok('  a driver free from 10:40 cannot be there in time either', f.state === 'NOT_ENOUGH_CAPACITY' && /earliest anyone could arrive/.test(f.short[0].says), f.line);
  f = feasibilityOf({ stops: [stop(1, { hardIntervals: win, hardStart: 480, hardEnd: 660 })], drivers: [drv('a', 3, 480)], assumptions: A });
  ok('  a driver from 8:00 can', f.state === 'READY_TO_PLAN', f.line);
  f = feasibilityOf({ stops: [stop(1, { hardIntervals: win, hardStart: 480, hardEnd: 660 })], drivers: [drv('a', 3, 480, 8 * 60 + 20, true)], assumptions: A });
  ok('  a driver who must leave by 8:20 cannot (the wood alone does not fit)', f.state === 'NOT_ENOUGH_CAPACITY', f.line);
  f = feasibilityOf({ stops: [stop(1, { hardIntervals: win, hardStart: 480, hardEnd: 660 })], drivers: [drv('a', 3, 480, 10 * 60, true)], assumptions: A });
  ok('  a driver from 8:00 who must leave by 10:00 can', f.state === 'READY_TO_PLAN', f.line);
  ok('no em dash in anything it says', !/—/.test(JSON.stringify(f)));
}

console.log('\n== 9. FEASIBILITY on a real day (no solve): the same numbers the planner holds ==');
{
  const { db, driver, order, raw } = world();
  const lowell = driver('Lowell Hargrove', 3.0), bowman = driver('Bowman Jolliffe', 3.0);
  order(D1, '8:00am-11:00am', 'Dana'); order(D1, null, 'Marla');
  let f = await dayFeasibility(db, D1);
  ok('nobody yet: NOT ENOUGH DRIVER CAPACITY', f.state === 'NOT_ENOUGH_CAPACITY' && /Nobody has said/.test(f.line), f.line);
  await say(db, lowell, D1, 'after 12');
  f = await dayFeasibility(db, D1);
  ok('Lowell from noon cannot meet an 8 to 11 promise', f.state === 'NOT_ENOUGH_CAPACITY' && f.short.some((s) => s.kind === 'WINDOW' && /Dana/.test(s.says)), f.short);
  await say(db, bowman, D1, 'yes');
  f = await dayFeasibility(db, D1);
  ok('Bowman says yes, all day: READY TO PLAN', f.state === 'READY_TO_PLAN' && f.numbers.can_drive === 2, f.line);
  ok('  the figures come from canonical planning capacity (3 junior-equivalents a truck)', f.numbers.trucks_ready === 2 && f.numbers.loads_needed === 1, f.numbers);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
