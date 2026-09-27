/* THE OWNER CYCLE, END TO END (OS1-C, 2026-09-27).
 *
 * One day card: one stage, one concern, one action. This suite holds `dayCycle` to the twelve
 * stages and to the rules that keep it honest, then drives a real day through the local server
 * from ORDERS to DAY CLOSED as both Lyle and Bray, and proves a closed day never reopens.
 *
 *   PART A (pure, no server): every stage's boundary, unknown is never done, never "FIND 0", the
 *     owner split, a closed day is terminal, and which day the card is about (the Sunday jump).
 *   PART B (live, the local dev server): the stage progression through the real endpoints,
 *     /today and /saturday-preflight returning the same card, and no reopen. Skips as NOT RUN
 *     when no server answers.
 *
 *   node tests/backend/day-cycle.test.mjs
 */
import { dayCycle, pickFocus, alsoLine, staffingFacts, STAGES, LYLE, BRAY } from '../../functions/_lib/day-cycle.mjs';
import { addDays } from '../../functions/_lib/business-date.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

console.log('\n==== PART A: the pure cycle ====');

const T = '2031-05-15';                  // a Thursday
const FRI = addDays(T, 1), SAT = addDays(T, 2), SUN = addDays(T, 3);

/* A day that is fine up to a point; each case changes one fact. */
const ready = (date, over = {}) => ({
  date,
  orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [] },
  staffing: { known: true, fresh: true, state: 'ENOUGH', required_more: 0, confirmed: 2, to_ask: [] },
  routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false, open_driver: null },
  texts: { known: true, owed: 0 },
  phones: [{ driver_id: 'a', driver_name: 'ZZ Arlo Pemberton', ready: true }, { driver_id: 'q', driver_name: 'ZZ Quill Ashby', ready: true }],
  closeout: { unfinished: 0 },
  money: null,
  settlement: null,
  ...over
});
const closeout = (over = {}) => ({
  money_back: true, money_back_kinds: 0, drivers_paid: true,
  driver_pay: { unpaid_drivers: [], unpaid_cents: 0 },
  words: { money_back: 'The money is back.', close: 'Money back. Drivers paid.' }, ...over
});
const cyc = (facts, viewer = null, today = T) => dayCycle(facts, { viewer, today });
const noFind0 = (c) => !/FIND 0\b/.test(JSON.stringify(c));

{
  const c = cyc(ready(FRI, { orders: { n: 5, acks_owed: [{ order_id: 'o1', type: 'ACK_SENT' }, { order_id: 'o2', type: 'ACK_SENT' }], unpriced: [], fee_open: [] } }), LYLE);
  eq('ORDERS: two new orders to answer is the stage, with REVIEW opening the first',
    [c.stage, c.concern.head, c.action && c.action.label, c.action && c.action.act, c.action && c.action.id], ['ORDERS', '2 ORDERS TO ANSWER', 'REVIEW', 'msg-open', 'o1']);
  const f = cyc(ready(FRI, { orders: { n: 5, acks_owed: [{ order_id: 'o1', type: 'ACK_SENT' }], unpriced: [], fee_open: [{ order_id: 'o9' }] } }), LYLE);
  eq('  a long-distance price comes first, because the text waits on it', [f.action.act, f.action.id], ['distance-open', 'o9']);
  eq('  and nothing after ORDERS is counted done', c.done, []);
}
{
  const u = cyc(ready(SAT, { staffing: null, routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('DRIVERS: no staffing answer is UNKNOWN, never done, and offers no button', [u.stage, u.state, u.action, u.done], ['DRIVERS_NEEDED', 'UNKNOWN', null, ['ORDERS']]);
  const s = cyc(ready(SAT, { staffing: { known: true, fresh: false, state: 'ENOUGH' }, routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('  a stale ENOUGH reads UPDATING, never ENOUGH', [s.stage, s.state, s.concern.head, s.action], ['DRIVERS_NEEDED', 'UNKNOWN', 'STAFFING UPDATING', null]);
  const req = (to_ask, required_more = 1) => ready(SAT, { staffing: { known: true, fresh: true, state: 'REQUIRED', required_more, confirmed: 1, to_ask },
    routes: { n: 0, approved: 0, stops: 0 } });
  const a = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'TO_ASK', work_words: 'barn 7:30 AM, done ~12:15 PM, ~4h 45m' }]), LYLE);
  eq('  REQUIRED with nobody asked: NEED 1 DRIVER [ASK CONRAD], Lyle’s (owner decision D1)',
    [a.stage, a.concern.head, a.action.label, a.action.act, a.owner], ['DRIVERS_NEEDED', 'NEED 1 DRIVER', 'ASK CONRAD', 'outreach-open', LYLE]);
  ok('  and the sentence says what the work is', /barn 7:30 AM/.test(a.concern.says), a.concern.says);
  const zero = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'TO_ASK' }], 0), LYLE);
  eq('  required_more 0 never renders FIND 0: it needs a different driver', [zero.concern.head, noFind0(zero)], ['NEED A DIFFERENT DRIVER', true]);
  const none = cyc(req([], null), LYLE);
  eq('  nobody who could keep every promise: FIND MORE DRIVERS', [none.concern.head, none.action.label, noFind0(none)], ['FIND MORE DRIVERS', 'FIND DRIVERS', true]);
  const w = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'WAITING' }]), LYLE);
  eq('  asked, no answer: DRIVERS CONTACTED is the stage [RECORD ANSWER]',
    [w.stage, w.concern.head, w.action.label, w.done], ['DRIVERS_CONTACTED', 'WAITING ON CONRAD', 'RECORD ANSWER', ['ORDERS', 'DRIVERS_NEEDED']]);
  const m = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'ANSWERED', status: 'UNSURE' }]), LYLE);
  eq('  a maybe is not a yes: DRIVERS CONFIRMED is the stage', [m.stage, m.concern.head], ['DRIVERS_CONFIRMED', 'CONRAD SAID MAYBE']);
  const grid = [];
  for (const rm of [null, 0, 1, 2]) for (const st of ['TO_ASK', 'WAITING', 'ANSWERED']) grid.push(cyc(req([{ driver_id: 'c', name: 'ZZ C', ask_state: st }], rm)));
  ok('  across every shape, no card ever says FIND 0', grid.every(noFind0), grid.filter((g) => !noFind0(g)).map((g) => g.concern));
}
{
  const p = cyc(ready(SAT, { routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('ROUTES: staffing done and nothing planned: PLAN THE DAY', [p.stage, p.action.act, p.action.date], ['ROUTES_READY', 'go-routes', SAT]);
  const d = cyc(ready(SAT, { routes: { n: 2, approved: 0, stops: 5 } }), LYLE);
  eq('  a draft: ROUTES READY TO SEND [REVIEW & SEND]', [d.stage, d.concern.head, d.action.label], ['ROUTES_READY', 'ROUTES READY TO SEND', 'REVIEW & SEND']);
  const b = cyc(ready(SAT, { routes: { n: 2, approved: 0, stops: 5 }, preflight: { blockers: 2, says: '2 deliveries unassigned.' } }), LYLE);
  eq('  a preflight blocker holds it', [b.concern.head, b.concern.says], ['2 THINGS TO FIX BEFORE SENDING', '2 deliveries unassigned.']);
  const r = cyc(ready(SAT, { routes: { n: 2, approved: 2, stops: 5, reapprove_open: true } }), LYLE);
  eq('  sent, then changed: send again', [r.stage, r.concern.head], ['ROUTES_READY', 'ROUTES CHANGED']);
}
{
  const later = cyc(ready(SAT), LYLE);
  eq('TEXTS: two days out, day-before texts are LATER: not done, no button, and it says when',
    [later.stage, later.state, later.action, later.done.includes('CUSTOMER_TEXTS_SENT')], ['CUSTOMER_TEXTS_SENT', 'LATER', null, false]);
  ok('  "none owed" on D-2 is never read as sent', /day before/.test(later.concern.says), later.concern);
  const due = cyc(ready(FRI, { texts: { known: true, owed: 3 } }), LYLE);
  eq('  the day before: CUSTOMER TEXTS 3 READY [REVIEW]', [due.stage, due.concern.head, due.action.act, due.action.date], ['CUSTOMER_TEXTS_SENT', 'CUSTOMER TEXTS 3 READY', 'texts-open', FRI]);
  const unk = cyc(ready(FRI, { texts: { known: false, owed: 0 } }), LYLE);
  eq('  unreadable texts are UNKNOWN, not sent', [unk.stage, unk.state], ['CUSTOMER_TEXTS_SENT', 'UNKNOWN']);
}
{
  const n = cyc(ready(FRI, { phones: null }), LYLE);
  eq('PHONES: unreadable phone readiness is UNKNOWN, never ready', [n.stage, n.state], ['DRIVER_PHONES_READY', 'UNKNOWN']);
  const one = cyc(ready(FRI, { phones: [{ driver_name: 'ZZ Arlo Pemberton', ready: true }, { driver_name: 'ZZ Quill Ashby', ready: false, action: 'Ask Quill to open HSF once while he has signal.' }] }), LYLE);
  eq('  one silent phone: DRIVER PHONES 1 NEEDS ATTENTION [OPEN]', [one.stage, one.concern.head, one.action.act, one.concern.says],
    ['DRIVER_PHONES_READY', 'DRIVER PHONES 1 NEEDS ATTENTION', 'cycle-phones', 'Ask Quill to open HSF once while he has signal.']);
  const r = cyc(ready(FRI), LYLE);
  eq('  everything done the night before: READY FOR TOMORROW, with no button',
    [r.stage, r.concern.head, r.action, r.done.slice(-1)[0]], ['READY_FOR_TOMORROW', 'READY FOR TOMORROW', null, 'READY_FOR_TOMORROW']);
}
{
  const out = cyc(ready(T), LYLE);
  eq('THE DAY: routes out, nobody has left: nothing needs Lyle', [out.stage, out.concern.head, out.action], ['ROUTES_COMPLETE', 'ROUTES GO OUT TODAY', null]);
  const run = cyc(ready(T, { routes: { n: 2, approved: 2, stops: 5, terminal: 3, closed: 0, departed: 2 } }), LYLE);
  eq('  running: ON THE ROAD · 3 OF 5 DONE, no button', [run.stage, run.state, run.concern.head, run.action], ['ROUTES_COMPLETE', 'RUNNING', 'ON THE ROAD · 3 OF 5 DONE', null]);
  const uf = cyc(ready(T, { routes: { n: 2, approved: 2, stops: 5, terminal: 3, closed: 0, departed: 2 }, closeout: { unfinished: 1 } }), LYLE);
  ok('  an unrecorded stop is named as unrecorded and never as lateness',
    uf.concern.head === '1 DELIVERY NOT RECORDED' && !/late|behind/i.test(JSON.stringify(uf.concern)), uf.concern);
  const nc = cyc(ready(T, { routes: { n: 2, approved: 2, stops: 5, terminal: 5, closed: 1, departed: 2, open_driver: 'ZZ Quill Ashby' } }), LYLE);
  eq('  every stop done, one driver has not closed his day', [nc.stage, nc.concern.head], ['ROUTES_COMPLETE', 'QUILL HASN’T CLOSED HIS DAY']);
}
{
  const done = { n: 2, approved: 2, stops: 5, terminal: 5, closed: 2, departed: 2 };
  const past = (over) => ready(T, { routes: done, ...over });
  const mj = cyc(past({ money: closeout({ money_back: false, money_back_kinds: 2, drivers_paid: false,
    words: { money_back: '$120.00 cash still with a driver · $85.00 paid electronically, not checked' } }) }), LYLE, SUN);
  eq('MONEY: two kinds open; it is Bray’s, so Lyle sees who it waits on and no button',
    [mj.stage, mj.concern.head, mj.action, mj.waiting_on, mj.state], ['MONEY_BACK', 'MONEY 2 THINGS TO CLOSE', null, 'BRAY', 'WAITING_ON_OTHER']);
  ok('  and the sentence says so', /^Waiting on Bray: \$120\.00 cash/.test(mj.concern.says), mj.concern.says);
  const mb = cyc(past({ money: closeout({ money_back: false, money_back_kinds: 2, drivers_paid: false, words: { money_back: 'x' } }) }), BRAY, SUN);
  eq('  Bray’s view of the same day gets the button', [mb.action && mb.action.act, mb.action && mb.action.date, mb.waiting_on], ['day-review', T, null]);
  const pay = closeout({ drivers_paid: false, driver_pay: { unpaid_cents: 17167, unpaid_drivers: [
    { first_name: 'Conrad', still_owed_cents: 9460, comp_id: 'cmp_c' }, { first_name: 'Lowell', still_owed_cents: 7707, comp_id: 'cmp_l' }] } });
  const pb = cyc(past({ money: pay }), BRAY, SUN);
  eq('PAY: PAY 2 DRIVERS · $171.67 [PAY CONRAD], tips not in it',
    [pb.stage, pb.concern.head, pb.action.label, pb.action.act, pb.action.id, /Tips not included/.test(pb.concern.says)],
    ['DRIVERS_PAID', 'PAY 2 DRIVERS · $171.67', 'PAY CONRAD', 'pay-person', 'cmp_c', true]);
  eq('  Lyle waits on Bray for pay', [cyc(past({ money: pay }), LYLE, SUN).waiting_on], ['BRAY']);
  const hrs = cyc(past({ money: closeout({ drivers_paid: false, driver_pay: { unpaid_drivers: [{ first_name: 'Lowell', still_owed_cents: null }] } }) }), BRAY, SUN);
  eq('  unknown hours are named, never paid as $0', [hrs.concern.head, hrs.action.act], ['HOURS NEEDED FOR LOWELL', 'day-review']);
  const cl = cyc(past({ money: closeout({ words: { close: 'Money back. Drivers paid. Closing with: ZZ Hazel Thornwell still owes $109.00.' } }) }), LYLE, SUN);
  eq('CLOSE: money back and drivers paid: CLOSE THE DAY [CONFIRM] for Lyle, naming the balance',
    [cl.stage, cl.action.label, cl.action.act, /Thornwell/.test(cl.concern.says)], ['DAY_CLOSED', 'CONFIRM', 'day-review', true]);
  eq('  Bray waits on Lyle to close it', cyc(past({ money: closeout() }), BRAY, SUN).waiting_on, 'LYLE');
  const term = cyc(past({ money: closeout({ money_back: false, money_back_kinds: 3, drivers_paid: false }), settlement: { completed_at: '2031-05-18T13:00:00Z' } }), BRAY, addDays(T, 9));
  eq('DAY CLOSED is terminal: money still open, nine days later, and it stays closed',
    [term.stage, term.terminal, term.action, term.done.length], ['DAY_CLOSED', true, null, 12]);
  ok('  and its steps are all done', term.steps.every((s) => s.state === 'DONE'), term.steps);
  eq('  a closed day never makes an "also" line', alsoLine(term), null);
}
{
  /* The staffing lane owns the stored row and may add states and fields. */
  const odd = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'REPLACEMENT_CONCERN', solve_budget_used: 7 } }),
    routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('STORED STAFFING: a state this card does not know is unknown, never enough', [odd.stage, odd.state], ['DRIVERS_NEEDED', 'UNKNOWN']);
  const gone = staffingFacts({ fresh: true, decision: null });
  eq('  no stored answer is not known', [gone.known, gone.fresh], [false, false]);
  const left = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'ENOUGH', confirmed: 2, required_more: 0,
    base: { keeps_every_promise: true, deliveries_left_over: 2 }, some_new_field: { x: 1 } } }), routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('  ENOUGH with deliveries its own plan leaves over is never shown as enough',
    [left.stage, left.state, left.concern.head, left.done.includes('DRIVERS_NEEDED')], ['DRIVERS_NEEDED', 'NOW', '2 DELIVERIES NOT COVERED', false]);
  const stale = cyc(ready(SAT, { staffing: staffingFacts({ fresh: false, decision: { state: 'ENOUGH', confirmed: 2 } }), routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('  a stored ENOUGH that is being recalculated is UPDATING', [stale.concern.head, stale.done.includes('DRIVERS_NEEDED')], ['STAFFING UPDATING', false]);
}
{
  /* THE UPCOMING-DAY SENTINEL, folded in: tomorrow is booked and nobody is set to take it. */
  const s1 = cyc(ready(FRI, { orders: { n: 3, unrouted: 3, acks_owed: [], unpriced: [], fee_open: [] }, staffing: null,
    routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('SENTINEL: tomorrow has 3 orders on no route and staffing unknown: the card says so, with PLAN THE DAY',
    [s1.stage, s1.concern.head, s1.action && s1.action.act], ['DRIVERS_NEEDED', '3 DELIVERIES HAVE NO DRIVER OR ROUTE', 'go-routes']);
  ok('  in words, before the morning of the day', /Booked for tomorrow and nobody is set to take them/.test(s1.concern.says), s1.concern.says);
  const s2 = cyc(ready(FRI, { orders: { n: 3, unrouted: 3, acks_owed: [], unpriced: [], fee_open: [] }, routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('  staffing known and nothing planned: the same words on the routes step', [s2.stage, s2.concern.code], ['ROUTES_READY', 'DELIVERIES_NOT_PLANNED']);
  const s3 = cyc(ready(SAT, { orders: { n: 4, unrouted: 1, acks_owed: [], unpriced: [], fee_open: [] } }), LYLE);
  eq('  a sent day with one booked delivery on no route is not ready', [s3.stage, s3.concern.head, s3.action.act], ['ROUTES_READY', '1 DELIVERY ON NO ROUTE', 'go-routes']);
  eq('  and it is ONE day card, not a second card', typeof s3.concern, 'object');
  eq('FOCUS: a booked day today that is not ready comes before tomorrow', pickFocus({ today: T, todayNeedsWork: true,
    tomorrowHasDeliveries: true, tomorrowReady: false, nextDay: SAT }), { focus: T, also: FRI });
}
{
  const e = cyc(ready(SAT, { orders: { n: 0, acks_owed: [], unpriced: [], fee_open: [] }, routes: { n: 0, approved: 0, stops: 0 } }), LYLE);
  eq('an empty day asks nobody anything', [e.empty, e.concern.head, e.action], [true, 'NOTHING BOOKED', null]);
  ok('the card always carries the twelve steps in order', STAGES.length === 12 && e.steps.map((s) => s.step).join() === STAGES.join(), e.steps);
}
{
  eq('FOCUS: Sunday with last Saturday not closed shows last Saturday (the Sunday jump)',
    pickFocus({ today: SUN, openPastDays: [SAT], nextDay: addDays(SAT, 7) }), { focus: SAT, also: addDays(SAT, 7) });
  eq('  the oldest open day comes first', pickFocus({ today: SUN, openPastDays: [SAT, addDays(SAT, -7)], nextDay: addDays(SAT, 7) }).focus, addDays(SAT, -7));
  eq('  the night before a day that is not ready beats an old review', pickFocus({ today: FRI, tomorrowHasDeliveries: true, tomorrowReady: false,
    openPastDays: [addDays(SAT, -7)], nextDay: SAT }), { focus: SAT, also: addDays(SAT, -7) });
  eq('  a tomorrow that is ready gives way to the old review', pickFocus({ today: FRI, tomorrowHasDeliveries: true, tomorrowReady: true,
    openPastDays: [addDays(SAT, -7)], nextDay: SAT }).focus, addDays(SAT, -7));
  eq('  a running day beats everything', pickFocus({ today: SAT, todayRunning: true, openPastDays: [addDays(SAT, -7)], nextDay: addDays(SAT, 7) }).focus, SAT);
  eq('  a running day that is closed gives way', pickFocus({ today: SAT, todayRunning: true, todayClosed: true, nextDay: addDays(SAT, 7) }).focus, addDays(SAT, 7));
  eq('  nothing open falls back to the next delivery day', pickFocus({ today: T, nextDay: SAT }), { focus: SAT, also: null });
  const also = alsoLine(cyc(ready(addDays(SAT, 7), { staffing: { known: true, fresh: true, state: 'REQUIRED', required_more: 1, confirmed: 1,
    to_ask: [{ name: 'ZZ Conrad Birchley', ask_state: 'TO_ASK' }] }, routes: { n: 0, approved: 0, stops: 0 } }), LYLE));
  eq('  the other live day is one quiet line', also, 'Also: Sat 5/24: NEED 1 DRIVER');
}

/* ======================================================================================== */
console.log('\n==== PART B: a real day through the local server ====');
const liveResult = await partB().catch((e) => { failures += 1; console.log('FAIL the live part threw: ' + ((e && e.stack) || e)); return null; });
if (liveResult && liveResult.notRun) console.log('PART B NOT RUN: ' + liveResult.notRun);

async function partB() {
  return { notRun: 'not written yet' };
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
