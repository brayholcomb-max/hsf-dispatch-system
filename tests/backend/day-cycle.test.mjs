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
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { dayCycle, pickFocus, alsoLine, staffingFacts, planStageLabel, nextDeliveryDay, STAGES, LYLE, BRAY } from '../../functions/_lib/day-cycle.mjs';
import { readFileSync } from 'node:fs';
import { addDays } from '../../functions/_lib/business-date.mjs';
import { weekday } from '../../functions/_lib/day-packet.mjs';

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
  /* The order confirmation is Lyle's (owner 2026-10-12; Release B had moved it to Bray, so the stage was Bray's). */
  const c = cyc(ready(FRI, { orders: { n: 5, acks_owed: [{ order_id: 'o1', type: 'ACK_SENT' }, { order_id: 'o2', type: 'ACK_SENT' }], unpriced: [], fee_open: [] } }), LYLE);
  eq('ORDERS: two new orders to answer is the stage, with REVIEW opening the first (Lyle’s confirmations)',
    [c.stage, c.concern.head, c.action && c.action.label, c.action && c.action.act, c.action && c.action.id], ['ORDERS', '2 ORDERS TO ANSWER', 'REVIEW', 'msg-open', 'o1']);
  const cb = cyc(ready(FRI, { orders: { n: 5, acks_owed: [{ order_id: 'o1', type: 'ACK_SENT' }, { order_id: 'o2', type: 'ACK_SENT' }], unpriced: [], fee_open: [] } }), BRAY);
  eq('  Bray sees the same stage, waiting on Lyle, with no button', [cb.stage, cb.waiting_on, cb.action], ['ORDERS', 'LYLE', null]);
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
  const a = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'TO_ASK', work_words: 'barn 7:30 AM, done ~12:15 PM, ~4h 45m' }]), BRAY);
  eq('  REQUIRED with nobody asked: NEED 1 DRIVER [ASK CONRAD], Bray’s (owner rule 2026-10-11: asking drivers is his; was Lyle’s under D1)',
    [a.stage, a.concern.head, a.action.label, a.action.act, a.owner], ['DRIVERS_NEEDED', 'NEED 1 DRIVER', 'ASK CONRAD', 'outreach-open', BRAY]);
  const aj = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'TO_ASK' }]), LYLE);
  eq('  Lyle sees the same stage waiting on Bray, with no button', [aj.stage, aj.waiting_on, aj.action], ['DRIVERS_NEEDED', 'BRAY', null]);
  ok('  and the sentence says what the work is', /barn 7:30 AM/.test(a.concern.says), a.concern.says);
  const zero = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'TO_ASK' }], 0), LYLE);
  eq('  required_more 0 never renders FIND 0: it needs a different driver', [zero.concern.head, noFind0(zero)], ['NEED A DIFFERENT DRIVER', true]);
  const none = cyc(req([], null), BRAY);
  eq('  nobody who could keep every promise: FIND MORE DRIVERS', [none.concern.head, none.action.label, noFind0(none)], ['FIND MORE DRIVERS', 'FIND DRIVERS', true]);
  const w = cyc(req([{ driver_id: 'c', name: 'ZZ Conrad Birchley', ask_state: 'WAITING' }]), BRAY);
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
  /* The day-before customer texts are Lyle's (lyle-texts-1, task-ownership.mjs; Bray's from 2026-10-11). */
  const due = cyc(ready(FRI, { texts: { known: true, owed: 3 } }), LYLE);
  eq('  the day before: CUSTOMER TEXTS 3 READY [REVIEW]', [due.stage, due.concern.head, due.action.act, due.action.date], ['CUSTOMER_TEXTS_SENT', 'CUSTOMER TEXTS 3 READY', 'texts-open', FRI]);
  const unk = cyc(ready(FRI, { texts: { known: false, owed: 0 } }), LYLE);
  eq('  unreadable texts are UNKNOWN, not sent', [unk.stage, unk.state], ['CUSTOMER_TEXTS_SENT', 'UNKNOWN']);
}
{
  const n = cyc(ready(FRI, { phones: null }), LYLE);
  eq('PHONES: unreadable phone readiness is UNKNOWN, never ready', [n.stage, n.state], ['DRIVER_PHONES_READY', 'UNKNOWN']);
  const one = cyc(ready(FRI, { phones: [{ driver_name: 'ZZ Arlo Pemberton', ready: true }, { driver_name: 'ZZ Quill Ashby', ready: false, action: 'Ask Quill to open HSF once while he has signal.' }] }), LYLE);
  eq('  one silent phone: DRIVER PHONES 1 NEEDS ATTENTION [OPEN], naming him', [one.stage, one.concern.head, one.action.act, one.concern.says],
    ['DRIVER_PHONES_READY', 'DRIVER PHONES 1 NEEDS ATTENTION', 'cycle-phones', 'Quill’s phone is not ready. Ask Quill to open HSF once while he has signal.']);
  const r = cyc(ready(FRI), LYLE);
  eq('  everything done the night before: <WEEKDAY> READY, with no button',
    [r.stage, r.concern.head, r.action, r.done.slice(-1)[0]], ['READY_FOR_TOMORROW', 'FRIDAY READY', null, 'READY_FOR_TOMORROW']);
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
    ['DRIVERS_PAID', 'PAY 2 DRIVERS · $171.67', 'PAY CONRAD', 'day-review', null, true]);
  eq('  Lyle waits on Bray for pay', [cyc(past({ money: pay }), LYLE, SUN).waiting_on], ['BRAY']);
  const hrs = cyc(past({ money: closeout({ drivers_paid: false, driver_pay: { unpaid_drivers: [{ first_name: 'Lowell', still_owed_cents: null }] } }) }), BRAY, SUN);
  eq('  unknown hours are named, never paid as $0', [hrs.concern.head, hrs.action.act], ['HOURS NEEDED FOR LOWELL', 'day-review']);
  const cl = cyc(past({ money: closeout({ words: { close: 'Money back. Drivers paid. Closing with: ZZ Hazel Thornwell still owes $109.00.' } }) }), BRAY, SUN);
  eq('CLOSE: money back and drivers paid: CLOSE THE DAY [CLOSE OUT DAY] for Bray (the close-out is his, owner 2026-10-12), naming the balance',
    [cl.stage, cl.action.label, cl.action.act, /Thornwell/.test(cl.concern.says)], ['DAY_CLOSED', 'CLOSE OUT DAY', 'day-review', true]);
  eq('  Lyle waits on Bray to close it', cyc(past({ money: closeout() }), LYLE, SUN).waiting_on, 'BRAY');
  const term = cyc(past({ money: closeout({ money_back: false, money_back_kinds: 3, drivers_paid: false }), settlement: { completed_at: '2031-05-18T13:00:00Z' } }), BRAY, addDays(T, 9));
  eq('DAY CLOSED is terminal: money still open, nine days later, and it stays closed',
    [term.stage, term.terminal, term.action, term.done.length], ['DAY_CLOSED', true, null, 13]);
  ok('  and its steps are all done', term.steps.every((s) => s.state === 'DONE'), term.steps);
  eq('  a closed day never makes an "also" line', alsoLine(term), null);
}
{
  /* The driver stages are Bray's (task-ownership.mjs, owner rule 2026-10-11), so this block reads the card as Bray. */
  /* The staffing lane owns the stored row and may add states and fields. */
  const odd = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'REPLACEMENT_CONCERN', solve_budget_used: 7 } }),
    routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  eq('STORED STAFFING: a state this card does not know is unknown, never enough', [odd.stage, odd.state], ['DRIVERS_NEEDED', 'UNKNOWN']);
  const gone = staffingFacts({ fresh: true, decision: null });
  eq('  no stored answer is not known', [gone.known, gone.fresh], [false, false]);
  const left = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'ENOUGH', confirmed: 2, required_more: 0,
    base: { keeps_every_promise: true, deliveries_left_over: 2 }, some_new_field: { x: 1 } } }), routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  eq('  ENOUGH with deliveries its own plan leaves over is never shown as enough',
    [left.stage, left.state, left.concern.head, left.done.includes('DRIVERS_NEEDED')], ['DRIVERS_NEEDED', 'NOW', '2 DELIVERIES NOT COVERED', false]);
  const stale = cyc(ready(SAT, { staffing: staffingFacts({ fresh: false, decision: { state: 'ENOUGH', confirmed: 2 } }), routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  eq('  a stored ENOUGH that is being recalculated is UPDATING', [stale.concern.head, stale.done.includes('DRIVERS_NEEDED')], ['STAFFING UPDATING', false]);

  /* OS1 review S1: ENOUGH after a base-search miss. The crew's own base solve was infeasible, a
     searched plan with nobody added keeps every promise, and `uncovered` is []. The stored `base`
     is the superseded infeasible solve; the card must not read it. */
  const miss = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'ENOUGH', confirmed: 2, required_more: 0,
    base_search_miss: true, uncovered: [], base: { keeps_every_promise: false, deliveries_left_over: 2 } } }),
    routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  ok('S1: ENOUGH after a base-search miss is never "N DELIVERIES NOT COVERED"',
    !/NOT COVERED|DOES NOT COVER/.test(JSON.stringify(miss.concern || {})) && miss.done.includes('DRIVERS_NEEDED'), [miss.stage, miss.concern]);
  const listed = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'SUGGESTED', confirmed: 2, required_more: 0,
    uncovered: ['o7'], base: { keeps_every_promise: true, deliveries_left_over: 0 } } }), routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  eq('  coverage is the stored answer\'s own list: one uncovered delivery is named from it',
    [listed.stage, listed.concern.head], ['DRIVERS_NEEDED', '1 DELIVERY NOT COVERED']);
  const clean = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'ENOUGH', confirmed: 2, required_more: 0,
    uncovered: [], base: { keeps_every_promise: true, deliveries_left_over: 0 } } }), routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  ok('  and an ordinary ENOUGH is done', clean.done.includes('DRIVERS_NEEDED'), clean.done);
  const f = staffingFacts({ fresh: true, decision: { state: 'ENOUGH', base_search_miss: true, uncovered: ['x'] } });
  eq('  staffingFacts carries base_search_miss and uncovered', [f.base_search_miss, f.uncovered], [true, ['x']]);

  /* OS1 review S2: KEEP OR RELEASE is the card's concern and action, never a done step. */
  const dn = { kind: 'KEEP_OR_RELEASE', why: 'KEEP_COSTS_MORE', keep: ['d_lowell'], keep_names: ['ZZ Lowell Pike'],
    instead: ['d_conrad'], instead_names: ['Conrad Vale'], extra_cents: 4200, premium_pct: 31.5, accepted: [] };
  const staffed = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'ENOUGH', confirmed: 2, required_more: 0,
    uncovered: [], decision_needed: dn, words: { headline: 'STAFFING READY', detail: '2 confirmed · no one else needed.' } } }),
    routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  eq('S2: ENOUGH with a keep-or-release decision stops at DRIVERS_NEEDED, NOW, with the question and DECIDE',
    [staffed.stage, staffed.state, staffed.concern.code, staffed.concern.head, staffed.action && staffed.action.label, staffed.action && staffed.action.act],
    ['DRIVERS_NEEDED', 'NOW', 'KEEP_OR_RELEASE', 'KEEP OR RELEASE LOWELL?', 'DECIDE', 'outreach-open']);
  ok('  saying what keeping him costs, in the stored decision\'s words', /costs \$42\.00 more/.test(staffed.concern.says) &&
    /Keep or release\?/.test(staffed.concern.says), staffed.concern.says);
  ok('  and the driver steps are NOT done', !staffed.done.includes('DRIVERS_NEEDED') && !staffed.done.includes('DRIVERS_CONFIRMED'), staffed.done);
  const swap = cyc(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'REQUIRED', mode: 'KEEP_OR_RELEASE',
    confirmed: 2, required_more: 1, uncovered: ['o1'], decision_needed: { ...dn, why: 'KEEP_NOT_FEASIBLE' },
    words: { headline: 'DECIDE: KEEP LOWELL?', detail: '2 confirmed · Conrad instead of Lowell would keep every promise.' } },
  }, [{ name: 'Conrad Vale', ask_state: 'TO_ASK' }]), routes: { n: 0, approved: 0, stops: 0 } }), BRAY);
  eq('S2: REQUIRED whose only answer is a swap is the keep-or-release question, not NEED 1 DRIVER / ASK the swap-in',
    [swap.concern.code, swap.concern.head, swap.action.label], ['KEEP_OR_RELEASE', 'KEEP OR RELEASE LOWELL?', 'DECIDE']);
  ok('  never "NEED 1 DRIVER"', !/NEED 1 DRIVER|ASK CONRAD/.test(JSON.stringify(swap)), swap.concern);
  const kf = staffingFacts({ fresh: true, decision: { state: 'REQUIRED', mode: 'KEEP_OR_RELEASE', decision_needed: dn } });
  eq('  staffingFacts carries mode and decision_needed', [kf.mode, kf.decision_needed && kf.decision_needed.kind], ['KEEP_OR_RELEASE', 'KEEP_OR_RELEASE']);

  /* OS1 review S6: TODAY's Saturday stage line reads the same stored answer as the day card. */
  const L = (decision, fresh = true) => planStageLabel({ decision, fresh });
  eq('S6: REQUIRED 1 more: "2 drivers confirmed, 1 more needed" (the card says NEED 1 DRIVER)',
    L({ state: 'REQUIRED', confirmed: 2, required_more: 1 }), '2 drivers confirmed, 1 more needed');
  eq('  ENOUGH: how many are confirmed, never how many said YES', L({ state: 'ENOUGH', confirmed: 1, uncovered: [] }), '1 driver confirmed');
  eq('  keep or release is said as the decision it is',
    L({ state: 'ENOUGH', confirmed: 2, decision_needed: dn }), '2 drivers confirmed, a keep-or-release decision is waiting');
  eq('  a swap needs a different driver', L({ state: 'REQUIRED', mode: 'REPLACE', confirmed: 2, required_more: 1 }), '2 drivers confirmed, a different driver needed');
  eq('  a stale answer is updating, not a count', L({ state: 'ENOUGH', confirmed: 3 }, false), 'Staffing is updating');
  eq('  no answer yet says so', planStageLabel({ decision: null, fresh: false }), 'Staffing is being worked out');
  eq('  a base-search miss is covered', L({ state: 'ENOUGH', confirmed: 2, base_search_miss: true, uncovered: [] }), '2 drivers confirmed');
  const todaySrc = readFileSync(new URL('../../functions/api/operator/today.js', import.meta.url), 'utf8');
  ok('  and TODAY builds the PLAN stage line from it, not from a count of YES rows',
    /stageLabel = planStageLabel\(await storedStaffing\(db, satDate\)/.test(todaySrc) && !/' can drive'/.test(todaySrc));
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
  ok('the card always carries the thirteen steps in order (the driver and Lyle texts are one of them)', STAGES.length === 13 && e.steps.map((s) => s.step).join() === STAGES.join(), e.steps);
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
  /* OWNER CYCLE DEFECT 4: TODAY passed this Saturday as the next day, and on a Saturday that is today. */
  eq('  NEXT DAY is strictly after today: Thursday -> this Saturday', nextDeliveryDay(SAT, T), SAT);
  eq('  on the Saturday itself -> next Saturday', nextDeliveryDay(SAT, SAT), addDays(SAT, 7));
  eq('  a Saturday behind the viewed day -> none', nextDeliveryDay(SAT, SUN), null);
  eq('  so on Saturday evening, closed, TODAY focuses the next Saturday, never the closed day',
    pickFocus({ today: SAT, todayRunning: true, todayClosed: true, nextDay: nextDeliveryDay(SAT, SAT) }).focus, addDays(SAT, 7));
  const todaySrc4 = readFileSync(new URL('../../functions/api/operator/today.js', import.meta.url), 'utf8');
  ok('  and TODAY asks nextDeliveryDay for it', /nextDay: nextDeliveryDay\(satDate, bizToday\)/.test(todaySrc4));
  const also = alsoLine(cyc(ready(addDays(SAT, 7), { staffing: { known: true, fresh: true, state: 'REQUIRED', required_more: 1, confirmed: 1,
    to_ask: [{ name: 'ZZ Conrad Birchley', ask_state: 'TO_ASK' }] }, routes: { n: 0, approved: 0, stops: 0 } }), LYLE));
  eq('  the other live day is one quiet line', also, 'Also: Sat 5/24: NEED 1 DRIVER');
}

/* ======================================================================================== */
console.log('\n==== PART C: one Saturday, Friday evening to nine days after it closed (in memory, fake clock) ====');
await partC().catch((e) => { failures += 1; console.log('FAIL the in-memory owner cycle threw: ' + ((e && e.stack) || e)); });

async function partC() {
  const { freshDb, ins } = await import('./_memory-db.mjs');
  const { sha256Hex } = await import('../../functions/_lib/auth.mjs');
  const { onRequestGet: todayGet } = await import('../../functions/api/operator/today.js');
  const mdue = await import('../../functions/api/operator/messages-due.js');
  const { onRequestPost: backOffice } = await import('../../functions/api/operator/back-office.js');
  const { onRequestPost: dayReviewPost } = await import('../../functions/api/operator/day-review.js');
  const { onRequestGet: dayMoneyGet } = await import('../../functions/api/operator/day-money.js');
  const { recordPaymentTruth } = await import('../../functions/_lib/money-truth.mjs');
  const { deriveObligations } = await import('../../functions/_lib/obligations.mjs');
  const { daySettlement } = await import('../../functions/_lib/day-review.mjs');
  const { dayMoney } = await import('../../functions/_lib/day-money.mjs');
  const { driverPaymentCustodyStatements } = await import('../../functions/_lib/cash-custody.mjs');
  const { loadDayFacts } = await import('../../functions/_lib/day-cycle.mjs');

  /* THE FAKE CLOCK. Everything in functions/ reads the time through Date, so moving Date moves
     the business day, the review catch-up, the 72-hour follow-up and TODAY's own idea of today. */
  const RealDate = Date;
  let offset = 0;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
    static now() { return RealDate.now() + offset; }
  }
  const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
  globalThis.Date = FakeDate;
  try {
    const D = '2031-05-17';                                  // a Saturday
    const at = (days, hhmmEt) => {                           // EDT is UTC-4 in May
      const [h, m] = hhmmEt.split(':').map(Number);
      return new RealDate(RealDate.parse(D + 'T00:00:00Z') + days * 86400000 + ((h + 4) * 60 + m) * 60000).toISOString();
    };
    setClock(at(-3, '10:00'));
    const { raw, db } = freshDb();
    const TS = new Date().toISOString();
    ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1650, created_at: TS });
    const RATE = raw.prepare(`SELECT driver_hourly_cents AS c FROM standards_revisions WHERE active = 1`).get().c;
    const LYLE_T = 'hsfo_cycle_lyle', BRAY_T = 'hsfo_cycle_bray';
    ins(raw, 'operator_devices', { id: 'opd_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: TS });
    ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY_T), active: 1, created_at: TS });

    const DRIVERS = [['drv_arlo', 'ZZ Arlo Pemberton'], ['drv_quill', 'ZZ Quill Ashby']];
    for (const [id, name] of DRIVERS) {
      ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-01' + (id === 'drv_arlo' ? '41' : '42'), active: 1,
        role: 'DRIVER', training_status: 'READY', created_at: TS, updated_at: TS });
      ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id, device_token_hash: 'x' + id, active: 1, created_at: TS });
      /* A sent day's drivers have trucks HSF can plan with (approval refuses otherwise): the TRUCKS KNOWN gate. */
      ins(raw, 'trucks', { id: 'trk_' + id, driver_id: id, name: 'Truck ' + id, active: 1, capacity_evidence: 'OBSERVED',
        capacity_juniors: 8, evidence_note: 'fixture', created_at: TS, updated_at: TS });
      ins(raw, 'routes', { id: 'rte_' + id, route_date: D, driver_id: id, status: 'APPROVED', version: 1,
        approved_at: at(-2, '17:00'), data_mode: 'PRODUCTION', created_at: TS, updated_at: at(-2, '17:00') });
    }
    const CUSTOMERS = [
      ['cedarby', 'drv_arlo', 'ZZ Orrin Cedarby', 29500], ['pellham', 'drv_arlo', 'ZZ Dana Pellham', 19900],
      ['thornwell', 'drv_quill', 'ZZ Hazel Thornwell', 10900]];
    for (const [i, [key, drv, name, due]] of CUSTOMERS.entries()) {
      ins(raw, 'orders', { id: 'ord_' + key, customer_name: name, phone: '(555) 010-015' + i, address: (100 + i) + ' Invented Ridge Rd',
        canonical_key: 'ord_' + key, amount_due_cents: due, package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED',
        requested_date: D, planned_date: D, archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
      ins(raw, 'route_stops', { id: 'stp_' + key, route_id: 'rte_' + drv, order_id: 'ord_' + key, stop_sequence: i + 1,
        status: 'PENDING', planned_arrival_min: 540 + 60 * i, planned_departure_min: 570 + 60 * i,
        finalized_amount_cents: due, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    }
    const due = (key) => raw.prepare(`SELECT amount_due_cents AS c FROM orders WHERE id = ?`).get('ord_' + key).c;

    const call = async (fn, token, path, body) => {
      const bg = [];
      const res = await fn({ request: new Request('https://x' + path, body
          ? { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : { headers: { Authorization: 'Bearer ' + token } }),
        env: { HSF_DB: db }, params: {}, waitUntil: (p) => bg.push(p) });
      const j = await res.json();
      await Promise.allSettled(bg);
      return { status: res.status, data: j.data || j };
    };
    const today = (token, q = '') => call(todayGet, token, '/api/operator/today' + q).then((r) => r.data);
    const cardOf = (t) => (t && t.saturday && t.saturday.cycle) || null;

    /* ---- FRIDAY EVENING: the texts, then the phones ---- */
    setClock(at(-1, '18:00'));
    let j = await today(LYLE_T), b = await today(BRAY_T);
    let jc = cardOf(j), bc = cardOf(b);
    /* Customer texting is Lyle's (lyle-texts-1, owner 2026-11-02; Bray's from 2026-10-11), so the texts stage is his and
       Bray waits on him. */
    eq('Fri 6 PM, Lyle: the card is tomorrow, and the texts are the stage, with the button',
      [jc && jc.date, jc && jc.stage, jc && jc.concern.head, jc && jc.action && jc.action.act],
      [D, 'CUSTOMER_TEXTS_SENT', 'CUSTOMER TEXTS 3 READY', 'texts-open']);
    eq('  Bray sees the same day and stage, waiting on Lyle, with no button',
      [bc && bc.stage, bc && bc.waiting_on, bc && bc.action], ['CUSTOMER_TEXTS_SENT', 'LYLE', null]);
    /* The day-before customer texts are Lyle's cards (lyle-texts-1, task-ownership.mjs): they are in HIS list. */
    const dayBefore = (j.needs_you || []).filter((n) => n.type === 'CUSTOMER_MESSAGE_DAY_BEFORE');
    ok('  the three day-before cards (Lyle’s list) fold under the day card, still in the list',
      dayBefore.length === 3 && dayBefore.every((n) => n.folded_under === 'DAY_CARD' && n.cycle_day === D), dayBefore.map((n) => n.folded_under));
    ok('  and the badge counts them once', Number(j.action_count) <= (j.needs_you || []).filter((n) => n.severity !== 'INFO' && n.folded_under !== 'DAY_CARD').length + 1,
      { badge: j.action_count, folded: jc && jc.folded });
    ok('  and none of them is on Bray’s list', !(b.needs_you || []).some((n) => n.type === 'CUSTOMER_MESSAGE_DAY_BEFORE'));

    const dueList = (await call(mdue.onRequestGet, LYLE_T, '/api/operator/messages-due')).data.due || [];
    for (const m of dueList.filter((x) => /^DAY_BEFORE/.test(String(x.kind || '')))) {
      const r = await call(mdue.onRequestPost, LYLE_T, '/api/operator/messages-due',
        { order_id: m.order_id, type: m.type, body_text: m.suggested_text, route_stop_id: m.route_stop_id || null,
          idempotency_key: 'cyc-' + m.order_id });
      ok('setup: Lyle records the day-before text for ' + m.order_id, r.status === 200, r.data);
    }
    jc = cardOf(await today(LYLE_T));
    /* THE DRIVER GROUP TEXT AND LYLE'S TEXT are the stage after the customer texts (owner-review-train-3). */
    eq('customer texts sent: the driver and Lyle texts are the stage, with one button',
      [jc.stage, jc.concern.head, jc.action && jc.action.act, jc.stage_words], ['DRIVER_LYLE_PACKET', 'TEXT THE CREW FOR ' + weekday(jc.date).toUpperCase(), 'day-packet', 'DRIVER & LYLE TEXTS']);
    {
      const { loadDayPacket, markSent } = await import('../../functions/_lib/day-packet-store.mjs');
      const pk = await loadDayPacket(db, D);
      ok('  the drafts are built from the sent routes and nothing is invented', pk.built.status === 'CURRENT' && pk.states.kinds.DRIVER_GROUP.draft.text.includes('Arlo'), pk.built.status);
      for (const kind of ['DRIVER_GROUP', 'LYLE']) {
        const sent = await markSent(db, D, { kind, fingerprint: pk.built.texts[kind].fingerprint, text: pk.built.texts[kind].text.replace(/\(not in the plan yet\)/g, 'TBD'), actor: { identity: 'BRAY' } });
        ok('  I SENT IT for ' + kind, sent.ok === true, sent);
      }
    }
    jc = cardOf(await today(LYLE_T));
    eq('texts sent: the phones are the stage, and no receipt is never READY',
      [jc.stage, jc.concern.head], ['DRIVER_PHONES_READY', 'DRIVER PHONES 2 NEED ATTENTION']);
    const receipt = (drv) => ins(raw, 'device_readiness', { id: 'rdy_' + drv, driver_id: drv, device_id: 'dev_' + drv,
      checked_at: new Date().toISOString(), for_date: D, verdict: 'READY', reason_codes: '[]',
      sw_controlling: 1, cache_complete: 1, storage_persisted: 1, storage_probe: 1, queue_probe: 1, queue_corrupt: 0,
      route_id: 'rte_' + drv, route_version: 1, local_route_id: 'rte_' + drv, local_route_version: 1,
      stop_count_server: drv === 'drv_arlo' ? 2 : 1, stop_count_local: drv === 'drv_arlo' ? 2 : 1 });
    setClock(at(-1, '20:00'));
    receipt('drv_arlo');
    jc = cardOf(await today(LYLE_T));
    eq('Arlo’s phone reports ready, Quill’s does not: one needs attention, by name',
      [jc.concern.head, /Quill/.test(jc.concern.says)], ['DRIVER PHONES 1 NEEDS ATTENTION', true]);
    receipt('drv_quill');
    jc = cardOf(await today(LYLE_T));
    eq('both ready: SATURDAY READY, and nothing to press', [jc.stage, jc.concern.head, jc.action], ['READY_FOR_TOMORROW', 'SATURDAY READY', null]);

    /* ---- SATURDAY: the run, and the money coming back ---- */
    setClock(at(0, '07:40'));
    for (const [id] of DRIVERS) {
      ins(raw, 'route_departures', { id: 'dep_' + id, route_id: 'rte_' + id, driver_id: id, delivery_date: D,
        departed_at: new Date().toISOString(), created_at: TS, updated_at: TS });
    }
    jc = cardOf(await today(LYLE_T));
    eq('Sat 7:40 AM: on the road, nothing needs Lyle', [jc.date, jc.stage, jc.concern.head, jc.action], [D, 'ROUTES_COMPLETE', 'ON THE ROAD · 0 OF 3 DONE', null]);

    setClock(at(0, '13:00'));
    const pay = { cedarby: { method: 'CASH', amount: due('cedarby'), tip: 1500 }, pellham: { method: 'VENMO', amount: due('pellham') },
      thornwell: { method: 'UNPAID', amount: null } };
    for (const [key] of CUSTOMERS) {
      raw.prepare(`UPDATE route_stops SET status = 'COMPLETE', updated_at = ? WHERE id = ?`).run(new Date().toISOString(), 'stp_' + key);
      ins(raw, 'completion_events', { event_id: 'ce_' + key, route_stop_id: 'stp_' + key, event_type: 'COMPLETE',
        client_created_at: new Date().toISOString(), server_received_at: new Date().toISOString() });
      ins(raw, 'payment_status', { route_stop_id: 'stp_' + key, method: pay[key].method, verified_amount_cents: pay[key].amount,
        tip_cents: pay[key].tip || 0, reconciliation_status: 'PENDING', custody_state: null, updated_at: new Date().toISOString() });
    }
    await db.batch(driverPaymentCustodyStatements(db, { stopId: 'stp_cedarby', method: 'CASH', cents: due('cedarby'),
      newId: (p) => p + '_' + Math.random().toString(16).slice(2, 10), ts: new Date().toISOString() }));
    const closeDay = (id, hhmm) => ins(raw, 'route_day_close', { route_id: 'rte_' + id, driver_id: id, delivery_date: D,
      return_kind: 'BARN', return_at: at(0, hhmm), closed_at: at(0, hhmm), closed_by: id, recorded_late: 0,
      stops_total: 1, stops_settled: 1, money_handoff: 'DONE', created_at: TS });
    closeDay('drv_arlo', '12:55');
    jc = cardOf(await today(LYLE_T));
    eq('every stop done, Quill has not closed his day', [jc.stage, jc.concern.head, jc.action], ['ROUTES_COMPLETE', 'QUILL HASN’T CLOSED HIS DAY', null]);
    closeDay('drv_quill', '12:10');
    j = await today(LYLE_T); b = await today(BRAY_T);
    jc = cardOf(j); bc = cardOf(b);
    eq('both closed: MONEY BACK is the stage, and it is Bray’s', [jc.stage, jc.waiting_on, jc.action, bc.action && bc.action.act],
      ['MONEY_BACK', 'BRAY', null, 'day-review']);
    ok('  the concern names cash with a driver and the unchecked Venmo, as kinds', /MONEY 2 THINGS TO CLOSE/.test(bc.concern.head) &&
      /cash still with a driver/.test(bc.concern.says) && /not checked/.test(bc.concern.says), bc.concern);
    ok('  no unrecorded delivery is ever called late', !/late|behind/i.test(JSON.stringify(jc.concern)), jc.concern);

    const r1 = await recordPaymentTruth(db, { orderId: 'ord_cedarby', paidCents: due('cedarby'), method: 'CASH', source: 'OPERATOR', actor: 'BRAY', reason: 'counted in' });
    const r2 = await recordPaymentTruth(db, { orderId: 'ord_pellham', paidCents: due('pellham'), method: 'VENMO', source: 'OPERATOR', actor: 'BRAY', reason: 'in the account' });
    ok('setup: Bray counts the cash in and checks the Venmo (money truth, the real writer)', r1.ok && r2.ok, [r1, r2]);
    for (const [id] of DRIVERS) {
      const w = await call(backOffice, BRAY_T, '/api/operator/back-office', { derive_work: 'rte_' + id });
      ok('setup: work derived from ' + id + '’s own clock', w.status === 200 && w.data.created === true, w.data);
    }
    const sw = await call(backOffice, BRAY_T, '/api/operator/back-office', { sweep_unpaid: true });
    ok('setup: pay released for both', sw.status === 200 && sw.data.released.length === 2, sw.data);
    bc = cardOf(await today(BRAY_T));
    ok('money back (Thornwell’s named balance and the undeposited cash do not hold it): DRIVER PAY is the stage for Bray',
      bc.stage === 'DRIVERS_PAID' && /^PAY 2 DRIVERS · \$/.test(bc.concern.head) && bc.action.act === 'day-review', bc);

    /* ---- SUNDAY: the card still shows Saturday ---- */
    setClock(at(1, '09:00'));
    jc = cardOf(await today(LYLE_T));
    eq('Sun 9 AM: the card is still Saturday (no Sunday jump), waiting on Bray for pay',
      [jc.date, jc.stage, jc.waiting_on], [D, 'DRIVERS_PAID', 'BRAY']);
    const dm = (await call(dayMoneyGet, BRAY_T, '/api/operator/day-money?date=' + D)).data;
    const arlo = dm.drivers.find((x) => x.driver_id === 'drv_arlo');
    ok('the pay text is the close-out’s now: the money screen carries none', arlo.pay_text === undefined, Object.keys(arlo));
    for (const d of dm.drivers) {
      const p = await call(backOffice, BRAY_T, '/api/operator/back-office', { pay: { compensation_id: d.comp_id, method: 'VENMO' } });
      ok('setup: Bray records ' + d.first_name + ' paid (method and amount; nothing is sent)', p.status === 200 && p.data.paid === true, p.data);
    }
    j = await today(LYLE_T); b = await today(BRAY_T);
    jc = cardOf(j); bc = cardOf(b);
    eq('drivers paid: CLOSE THE DAY is Bray’s [CLOSE OUT DAY]', [bc.stage, bc.action && bc.action.label, jc.waiting_on], ['DAY_CLOSED', 'CLOSE OUT DAY', 'BRAY']);
    ok('  and it names the balance it will close with', /Thornwell still owes \$109\.00/.test(jc.concern.says), jc.concern.says);
    const closeR = await call(dayReviewPost, LYLE_T, '/api/operator/day-review', { date: D });
    ok('Lyle confirms: the day is closed, naming the balance', closeR.status === 200 && closeR.data.settled === true &&
      (closeR.data.closing_with || []).some((c) => /Thornwell/.test(c.name)), closeR.data);
    const settledAt = (await daySettlement(db, D)).completed_at;

    /* ---- NINE DAYS AFTER: nothing brings it back ---- */
    let reopened = [], stayedPaid = true, receivableSeen = false;
    for (let k = 1; k <= 9; k++) {
      setClock(at(1 + k, '09:00'));
      const jt = await today(LYLE_T), bt = await today(BRAY_T);
      await deriveObligations(db, {});
      const pinned = cardOf(await today(LYLE_T, '?focus=' + D));
      const direct = dayCycle(await loadDayFacts(db, D, { today: new Date(Date.now()).toISOString().slice(0, 10) }), { viewer: LYLE, today: addDays(D, 1 + k) });
      const openReview = raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DAY_REVIEW' AND entity_id = ? AND completed_at IS NULL`).get(D).n;
      const st = await daySettlement(db, D);
      const focusIsD = [cardOf(jt), cardOf(bt)].some((c) => c && c.date === D);
      if (!pinned || pinned.stage !== 'DAY_CLOSED' || !pinned.terminal || direct.stage !== 'DAY_CLOSED' || openReview ||
          !st || st.completed_at !== settledAt || focusIsD) {
        reopened.push({ k, pinned: pinned && pinned.stage, direct: direct.stage, openReview, focusIsD });
      }
      const m = await dayMoney(db, D);
      if (!m.drivers.every((d) => d.pay_state === 'PAID')) stayedPaid = false;
      /* The named balance is a real receivable, and it surfaces as its own card once the follow-up is due. */
      const fu = raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations o JOIN revenue_entries r ON r.id = o.entity_id
        WHERE o.type = 'FOLLOW_UP_UNPAID' AND o.completed_at IS NULL AND r.order_id = 'ord_thornwell'`).get().n;
      if (fu) receivableSeen = true;
      if (k === 5) {
        /* A late, explicit event: Thornwell pays. It is recorded as money; it does not reopen the day. */
        const late = await recordPaymentTruth(db, { orderId: 'ord_thornwell', paidCents: due('thornwell'), method: 'CASH', source: 'OPERATOR', actor: 'BRAY', reason: 'paid a week late' });
        ok('day +5: Thornwell’s late payment is recorded', late.ok, late);
      }
    }
    eq('nine days of TODAY loads, re-derived obligations and re-run cycles: the day never reopened', reopened, []);
    ok('  every paid driver stayed PAID', stayedPaid, null);
    ok('  the named balance stayed a real receivable and surfaced as its own card (never hidden)', receivableSeen, null);
    const rev = raw.prepare(`SELECT status FROM revenue_entries WHERE order_id = 'ord_thornwell'`).get();
    ok('  and after the late payment it is paid, with the day still closed', rev && /PAID|RECONCILED|RECEIVED/.test(rev.status) &&
      (await daySettlement(db, D)).completed_at === settledAt, rev);
  } finally {
    globalThis.Date = RealDate;
  }
}

/* ======================================================================================== */
console.log('\n==== PART B: a real day through the local server ====');
const liveResult = await partB().catch((e) => { failures += 1; console.log('FAIL the live part threw: ' + ((e && e.stack) || e)); return null; });
if (liveResult && liveResult.notRun) console.log('PART B NOT RUN: ' + liveResult.notRun);

async function partB() {
  const { emptyDays } = await import('../fixture-day.mjs');
  const { approveDay, giveTruck } = await import('./_approve-helper.mjs');
  const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
  const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
  const req = async (path, opts = {}) => {
    const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined });
    let j = null; try { j = await res.json(); } catch { j = null; }
    return { status: res.status, data: j && j.data !== undefined ? j.data : j };
  };
  const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
  if (health !== 200) return { notRun: 'no dev server on ' + API };

  const stamp = String(Date.now()).slice(-6);
  const lyle = await req('/api/operator/enroll', { body: { identity: 'OPERATOR', label: 'Cycle Lyle ' + stamp } });
  const bray = await req('/api/operator/enroll', { body: { identity: 'BRAY', label: 'Cycle Bray ' + stamp } });
  ok('B setup: Lyle and Bray are signed in', lyle.status === 200 && bray.status === 200 && lyle.data.device_token && bray.data.device_token,
    [lyle.status, bray.status]);
  const JT = lyle.data.device_token, BT = bray.data.device_token;
  const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9120, count: 1 });

  const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Arlo Cyclewood ' + stamp,
    phone: '(555) 016-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
  ok('B setup: a driver', drv.status === 200 && drv.data.driver_id, drv.data);
  const truck = await giveTruck(req, drv.data.driver_id);
  ok('B setup: with a truck', truck && truck.status === 200, truck && truck.data);
  const av = await req('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id, response: 'YES' } });
  ok('B setup: who said yes', av.status === 200, av.data);
  const names = ['ZZ Orrin Cedarby', 'ZZ Dana Pellham', 'ZZ Hazelmoor'];
  const orderIds = [];
  for (const [i, name] of names.entries()) {
    const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'cycle-' + stamp + '-' + i,
      customer_name: name + ' ' + stamp, phone: '(555) 017-' + String(1000 + Number(stamp.slice(-3)) + i).slice(-4),
      address: (210 + i) + ' Invented Hollow Ln, Cumming', service: 'STACKED', requested_date: DAY,
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    ok('B setup: order for ' + name, o.status === 200 && o.data.order_id, o.data);
    orderIds.push(o.data.order_id);
  }
  /* The price is read back from what the server stored, never typed. */
  const one = await req('/api/operator/orders/' + orderIds[0]);
  const priced = one.data && (one.data.order || one.data);
  ok('B the server priced the order itself (no price is typed in this suite)',
    one.status === 200 && Number(priced && priced.amount_due_cents) > 0, priced && priced.amount_due_cents);

  const card = async (token, q = '?focus=' + DAY) => ((await req('/api/operator/today' + q, { token })).data || {}).saturday;
  let jc = (await card(JT)).cycle, bc = (await card(BT)).cycle;
  const due = ((await req('/api/operator/messages-due', { token: JT })).data.due || []).filter((m) => orderIds.includes(m.order_id));
  const acks = due.filter((m) => m.kind === 'ACKNOWLEDGMENT');
  if (acks.length) {
    /* The order confirmation is Lyle's (owner 2026-10-12; Release B had moved it to Bray). */
    eq('B ORDERS: new orders to answer are Lyle’s stage (the confirmations), REVIEW opens one of ours',
      [jc.date, jc.stage, jc.action && jc.action.act, orderIds.includes(jc.action && jc.action.id)], [DAY, 'ORDERS', 'msg-open', true]);
    eq('  Bray sees the same stage, waiting on Lyle', [bc.stage, bc.waiting_on, bc.action], ['ORDERS', 'LYLE', null]);
    for (const m of acks) {
      const r = await req('/api/operator/messages-due', { token: JT, body: { order_id: m.order_id, type: m.type,
        body_text: m.suggested_text, idempotency_key: 'cyc-ack-' + m.order_id } });
      ok('B setup: acknowledgement recorded', r.status === 200, r.data);
    }
  } else {
    ok('B ORDERS: nothing to answer, so ORDERS is done', (jc.done || []).includes('ORDERS'), jc);
  }
  jc = (await card(JT)).cycle; bc = (await card(BT)).cycle;
  ok('B DRIVERS: a far-future day nobody has worked out staffing for is never done and never FIND 0',
    jc.stage === 'DRIVERS_NEEDED' && jc.state !== 'DONE' && !(jc.done || []).includes('DRIVERS_NEEDED') && noFind0(jc) && noFind0(bc), jc);

  const ap = await approveDay(req, DAY);
  ok('B setup: the day is approved through the one safe service', ap.ok, { status: ap.status, data: ap.data && ap.data.error });
  const after = await card(JT);
  jc = after.cycle;
  ok('B ROUTES: sent routes are the authority: drivers and routes done',
    ['DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'ROUTES_READY'].every((x) => (jc.done || []).includes(x)), jc.done);
  eq('  and a far-off day waits for its day-before texts, with no button', [jc.stage, jc.state, jc.action], ['CUSTOMER_TEXTS_SENT', 'LATER', null]);
  const pf = await req('/api/operator/saturday-preflight?date=' + DAY, { token: JT });
  ok('B PREFLIGHT: the preflight returns the same card for the same day',
    pf.status === 200 && pf.data.cycle && pf.data.cycle.date === DAY && pf.data.cycle.stage === jc.stage &&
    pf.data.cycle.basis === 'PREFLIGHT' && JSON.stringify(pf.data.cycle.done) === JSON.stringify(jc.done), pf.data && pf.data.cycle);
  const plain = (await req('/api/operator/today', { token: JT })).data || {};
  ok('B TODAY without a pin still answers with one day card', !!(plain.saturday && plain.saturday.cycle && plain.saturday.cycle.stage),
    plain.saturday && plain.saturday.cycle);
  ok('B TODAY stays inside its round-trip budget (40)', Number(plain.perf && plain.perf.d1_round_trips) <= 40, plain.perf);
  return {};
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
