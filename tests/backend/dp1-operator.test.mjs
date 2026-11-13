/* DP1 — THE OPERATOR HALF: TODAY IS CURRENT, CASH IS ENTERED ONCE, NO DEAD ENDS (2026-09-30).
 *
 * The design/perf checkpoint (DESIGN_PERF_CHECKPOINT.md) walked a real day and found:
 *   - TODAY led with an empty Saturday while tomorrow still needed a driver, because dayCard()
 *     passed `undefined` for tomorrowReady and pickFocus defaulted it to true;
 *   - a day that had already run kept its pre-run cards (staffing, outreach, "phones not ready");
 *   - Bray entered every cash payment twice: I HAVE IT moved the ledger row, and only a second,
 *     typed confirmation counted the payment in, so the day said "cash still with a driver";
 *   - staffing said READY with a confirmed driver HSF had no truck for, and the plan then refused;
 *   - HOURS NEEDED opened a day review with no hours control.
 *
 *   PART A (pure)        the day card's lead, the truck rule, the hours action, a day that ran.
 *   PART M (in memory)   I HAVE IT through the real handler: canonical once, replay, correction.
 *   PART T (in memory)   TODAY through the real handler: a day that ran drops its pre-run cards,
 *                        a resolved money warning disappears, the hours card opens the hours.
 *   PART B (live)        a confirmed driver with no truck, through the local server. NOT RUN
 *                        when no server answers.
 *
 *   node tests/backend/dp1-operator.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { dayCycle, pickFocus, staffingFacts, dayCard, LYLE, BRAY } from '../../functions/_lib/day-cycle.mjs';
import { decide, staffingWords, staffingObligations } from '../../functions/_lib/staffing-decision.mjs';
import { addDays, businessToday } from '../../functions/_lib/business-date.mjs';
import { freshDb, ins } from './_memory-db.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 500)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

/* ======================================================================================== */
console.log('\n==== PART A: pure ====');

const T = '2031-05-15';                  // a Thursday
const FRI = addDays(T, 1), SAT = addDays(T, 2);
const ready = (date, over = {}) => ({
  date,
  orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [] },
  staffing: { known: true, fresh: true, state: 'ENOUGH', required_more: 0, confirmed: 2, to_ask: [], crew_truck_needed: [] },
  routes: { n: 0, approved: 0, stops: 0, terminal: 0, closed: 0, departed: 0, delivered: 0, reapprove_open: false, open_driver: null },
  texts: { known: true, owed: 0 },
  phones: [],
  closeout: { unfinished: 0 },
  money: null,
  settlement: null,
  ...over
});

/* 4. THE LEAD CARD: a real tomorrow concern outranks an empty later day. */
{
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  /* Tomorrow (Friday) is booked and nobody has worked out who drives it: not ready. */
  for (const i of [1, 2]) {
    ins(raw, 'orders', { id: 'ord_lead' + i, customer_name: 'ZZ Lead Customer ' + i, phone: '(555) 010-02' + i + '0',
      address: i + '0 Invented Lead Rd', canonical_key: 'ord_lead' + i, amount_due_cents: 29500, package: 'JUNIOR',
      service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: FRI, planned_date: FRI, pre_cutover: 0,
      data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  }
  const card = await dayCard(db, { today: T, viewer: LYLE, obligations: [], nextDay: SAT });
  eq('4. dayCard: a booked, unready tomorrow leads — never the empty Saturday after it', card.focus, FRI);
  ok('   and the card says what the day needs (staffing, never READY)', card.cycle && card.cycle.date === FRI &&
    card.cycle.stage === 'DRIVERS_NEEDED' && card.cycle.state !== 'DONE', card.cycle && [card.cycle.stage, card.cycle.state]);
  eq('   pickFocus with the boolean the card now passes', pickFocus({ today: T, tomorrowHasDeliveries: true, tomorrowReady: false, nextDay: SAT }).focus, FRI);
  const src = (await import('node:fs')).readFileSync(new URL('../../functions/_lib/day-cycle.mjs', import.meta.url), 'utf8');
  ok('   and the call site can no longer hand pickFocus `undefined` for tomorrowReady',
    /tomorrowReady: !!\(/.test(src), null);
}

/* 15. A DRIVER WITH NO TRUCK HSF CAN PLAN IS NEVER THE READY ANSWER. */
{
  const s = (feasible, cents, used, work) => ({ feasible, deferred: feasible ? 0 : 1, violations: 0, labor_cents: cents,
    drivers_used: used, work_by_driver: work });
  const base = s(false, null, 1, { crew: {} });
  const options = [
    { added: ['nocar'], summary: s(true, 14740, 2, { crew: {}, nocar: {} }) },
    { added: ['truck'], summary: s(true, 14740, 2, { crew: {}, truck: {} }) }
  ];
  const plain = decide({ confirmed: 1, confirmed_ids: ['crew'], base, options });
  const told = decide({ confirmed: 1, confirmed_ids: ['crew'], base, options, estimated_ids: ['nocar'] });
  eq('15. decide(): at the same cost, the driver with a truck HSF can plan is the one asked', told.best_option.added, ['truck']);
  eq('   without the estimate list the order is exactly as before (first solved)', plain.best_option.added, ['nocar']);
  const dearer = [{ added: ['nocar'], summary: s(true, 12000, 2, { crew: {}, nocar: {} }) },
    { added: ['truck'], summary: s(true, 14740, 2, { crew: {}, truck: {} }) }];
  eq('   a cheaper plan that needs a truck HSF does not have does not win',
    decide({ confirmed: 1, confirmed_ids: ['crew'], base, options: dearer, estimated_ids: ['nocar'] }).best_option.added, ['truck']);
  eq('   when he is the only one who helps, he is still asked (the owner’s rule: still a driver)',
    decide({ confirmed: 1, confirmed_ids: ['crew'], base, options: [dearer[0]], estimated_ids: ['nocar'] }).best_option.added, ['nocar']);

  /* The day card: a confirmed driver the crew's plan needs, on an estimated truck. */
  const facts = staffingFacts({ fresh: true, decision: { state: 'ENOUGH', confirmed: 1, required_more: 0,
    crew_truck_needed: [{ driver_id: 'drv_owen', name: 'ZZ Owen Brandt' }] } });
  eq('   staffingFacts carries who has no truck', facts.crew_truck_needed, [{ driver_id: 'drv_owen', name: 'ZZ Owen Brandt' }]);
  /* Staffing and a driver's truck are Bray's (task-ownership.mjs), so the card is read as Bray. */
  const c = dayCycle(ready(SAT, { staffing: facts }), { viewer: BRAY, today: T });
  eq('   the day card is NOT ready: the drivers step is the concern, before any plan',
    [c.stage, c.state, c.concern.head], ['DRIVERS_NEEDED', 'NOW', 'OWEN HAS NO TRUCK TO PLAN WITH']);
  eq('   and its one action adds his truck', [c.action && c.action.act, c.action && c.action.id], ['fix-truck', 'drv_owen']);
  ok('   nothing after it is done', !(c.done || []).includes('DRIVERS_NEEDED') && !(c.done || []).includes('ROUTES_READY'), c.done);
  const w = staffingWords({ state: 'ENOUGH', confirmed: 1, crew_truck_needed: [{ driver_id: 'drv_owen', name: 'ZZ Owen Brandt' }] });
  ok('   the staffing words never say READY', !/READY/.test(w.headline) && /OWEN/.test(w.headline), w);
  const ob = staffingObligations({ date: SAT, state: 'ENOUGH', confirmed: 1, words: w,
    crew_truck_needed: [{ driver_id: 'drv_owen', name: 'ZZ Owen Brandt' }], tightness: { tight: true, says: 'x' } });
  const card = ob.raise.find((r) => r.type === 'DAY_STAFFING');
  ok('   and the day-level card says TRUCK NEEDED, not "STAFFING READY — GETTING TIGHT"',
    card && !/STAFFING READY/.test(card.summary) && /TRUCK NEEDED/.test(card.summary), card);
  const fine = dayCycle(ready(SAT, { staffing: staffingFacts({ fresh: true, decision: { state: 'ENOUGH', confirmed: 1 } }) }), { viewer: LYLE, today: T });
  ok('   control: with every truck plannable the drivers steps are done', (fine.done || []).includes('DRIVERS_CONFIRMED'), fine.done);
  const req = dayCycle(ready(SAT, { staffing: { known: true, fresh: true, state: 'REQUIRED', required_more: 1, confirmed: 0,
    to_ask: [{ driver_id: 'drv_owen', name: 'ZZ Owen Brandt', ask_state: 'TO_ASK', truck_estimated: true }] } }), { viewer: LYLE, today: T });
  ok('   asking a driver HSF has no truck for says so before anyone is asked', /no truck it can plan Owen with/.test(req.concern.says), req.concern.says);
}

/* 16. HOURS NEEDED OPENS THE HOURS. */
{
  const c = dayCycle(ready(T, {
    routes: { n: 1, approved: 1, stops: 3, terminal: 3, closed: 1, departed: 0, delivered: 3, reapprove_open: false, open_driver: null },
    money: { money_back: true, money_back_kinds: 0, drivers_paid: false,
      driver_pay: { unpaid_drivers: [{ driver_id: 'drv_cole', first_name: 'Cole', still_owed_cents: null }], unpaid_cents: 0 },
      words: { money_back: 'The money is back.', close: 'x' } }
  }), { viewer: BRAY, today: T });
  eq('16. HOURS NEEDED: the day card’s action is ENTER HOURS for that driver on that day',
    [c.stage, c.concern.code, c.action && c.action.label, c.action && c.action.act, c.action && c.action.driver, c.action && c.action.date],
    ['DRIVERS_PAID', 'HOURS_NEEDED', 'ENTER HOURS', 'dm-hours', 'drv_cole', T]);
}

/* 2 (pure). A DAY THAT RAN is judged from the run on, even when no departure was recorded. */
{
  const ran = dayCycle(ready(T, {
    routes: { n: 1, approved: 1, stops: 3, terminal: 3, closed: 1, departed: 0, delivered: 3, reapprove_open: false, open_driver: null },
    phones: [{ driver_id: 'drv_cole', driver_name: 'ZZ Cole Ramsey', ready: false }],
    money: { money_back: false, money_back_kinds: 1, drivers_paid: false, driver_pay: { unpaid_drivers: [] },
      words: { money_back: '$1437.00 cash still with a driver', close: 'x' } }
  }), { viewer: BRAY, today: T });
  ok('2. a delivered day with no departure record is past its phones: MONEY is the stage, not DRIVER PHONES',
    ran.stage === 'MONEY_BACK' && !/PHONE/.test(ran.concern.head), [ran.stage, ran.concern.head]);
  const notYet = dayCycle(ready(T, {
    routes: { n: 1, approved: 1, stops: 3, terminal: 0, closed: 0, departed: 0, delivered: 0, reapprove_open: false, open_driver: null },
    phones: [{ driver_id: 'drv_cole', driver_name: 'ZZ Cole Ramsey', ready: false }]
  }), { viewer: LYLE, today: T });
  ok('   control: before anything is delivered, a phone that is not ready is still the stage', notYet.stage === 'DRIVER_PHONES_READY', notYet.stage);
}

/* ======================================================================================== */
console.log('\n==== PART M: I HAVE IT, through the real handler (in memory) ====');
await partM().catch((e) => { failures += 1; console.log('FAIL part M threw: ' + ((e && e.stack) || e)); });

async function handlerWorld() {
  const { sha256Hex } = await import('../../functions/_lib/auth.mjs');
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, created_at: TS });
  const LYLE_T = 'hsfo_dp1_lyle', BRAY_T = 'hsfo_dp1_bray';
  ins(raw, 'operator_devices', { id: 'opd_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: TS });
  ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY_T), active: 1, created_at: TS });
  const call = async (fn, token, path, body) => {
    const bg = [];
    const res = await fn({ request: new Request('https://x' + path, body
        ? { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : { headers: { Authorization: 'Bearer ' + token } }),
      env: { HSF_DB: db }, params: {}, waitUntil: (p) => bg.push(p) });
    const j = await res.json();
    await Promise.allSettled(bg);
    return { status: res.status, data: j.data || j, error: j.error || null };
  };
  /* A delivered day: one driver, the stops done, payments reported at the door. */
  const deliveredDay = async (D, stops, { closed = true } = {}) => {
    const { driverPaymentCustodyStatements } = await import('../../functions/_lib/cash-custody.mjs');
    ins(raw, 'drivers', { id: 'drv_cole', display_name: 'ZZ Cole Ramsey', phone: '(555) 010-0131', active: 1, role: 'DRIVER',
      training_status: 'READY', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_cole', driver_id: 'drv_cole', name: 'Truck cole', active: 1, capacity_evidence: 'OBSERVED',
      capacity_juniors: 8, evidence_note: 'fixture', created_at: TS, updated_at: TS });
    ins(raw, 'routes', { id: 'rte_cole', route_date: D, driver_id: 'drv_cole', status: 'APPROVED', version: 1,
      approved_at: TS, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    for (const [i, st] of stops.entries()) {
      ins(raw, 'orders', { id: 'ord_' + st.key, customer_name: 'ZZ ' + st.key + ' Customer', phone: '(555) 010-01' + (50 + i),
        address: (100 + i) + ' Invented Money Rd', canonical_key: 'ord_' + st.key, amount_due_cents: st.due, package: 'JUNIOR',
        service: 'STACKED', order_status: 'COMPLETED', requested_date: D, planned_date: D, pre_cutover: 0,
        data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
      ins(raw, 'route_stops', { id: 'stp_' + st.key, route_id: 'rte_cole', order_id: 'ord_' + st.key, stop_sequence: i + 1,
        status: 'COMPLETE', finalized_amount_cents: st.due, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
      ins(raw, 'completion_events', { event_id: 'ce_' + st.key, route_stop_id: 'stp_' + st.key, event_type: 'COMPLETE',
        client_created_at: TS, server_received_at: TS });
      ins(raw, 'payment_status', { route_stop_id: 'stp_' + st.key, method: st.method, verified_amount_cents: st.reported ?? null,
        tip_cents: st.tip || 0, reconciliation_status: st.reconciled ? 'RECONCILED' : 'PENDING', custody_state: null, updated_at: TS });
      if (st.method === 'CASH' || st.method === 'CHECK') {
        await db.batch(driverPaymentCustodyStatements(db, { stopId: 'stp_' + st.key, method: st.method, cents: st.reported ?? null,
          newId: (p) => p + '_' + st.key + '_' + Math.random().toString(16).slice(2, 8), ts: TS }));
      }
    }
    if (closed) {
      ins(raw, 'route_day_close', { route_id: 'rte_cole', driver_id: 'drv_cole', delivery_date: D, return_kind: 'BARN',
        return_at: TS, closed_at: TS, closed_by: 'drv_cole', recorded_late: 0, stops_total: stops.length,
        stops_settled: stops.length, money_handoff: 'DONE', created_at: TS });
    }
  };
  return { raw, db, TS, call, LYLE_T, BRAY_T, deliveredDay };
}

async function partM() {
  const W = await handlerWorld();
  const { raw, db, call, BRAY_T } = W;
  const { onRequestPost: backOffice } = await import('../../functions/api/operator/back-office.js');
  const { onRequestPost: moneyTruthPost } = await import('../../functions/api/operator/money-truth.js');
  const { convergeLedger } = await import('../../functions/_lib/money-truth.mjs');
  const { deriveObligations } = await import('../../functions/_lib/obligations.mjs');
  const { dayMoneyOpen, dayCloseFacts } = await import('../../functions/_lib/day-money.mjs');
  const D = '2031-06-04';
  await W.deliveredDay(D, [
    { key: 'counted', method: 'CASH', due: 29500, reported: 29500, tip: 1500 },
    { key: 'second', method: 'CASH', due: 10900, reported: 10900 },
    { key: 'nofigure', method: 'CASH', due: 10900, reported: null },
    { key: 'check', method: 'CHECK', due: 3900, reported: 3900 }
  ]);
  await convergeLedger(db, { actor: 'TEST' });
  await deriveObligations(db, {});
  const q = (sql, ...a) => raw.prepare(sql).all(...a);
  const one = (sql, ...a) => raw.prepare(sql).get(...a);
  const custodyOf = (key) => q(`SELECT id, held_by_kind, status, source, amount_cents, amount_source, supersedes_id FROM cash_custody
    WHERE route_stop_id = ? ORDER BY created_at, id`, 'stp_' + key);
  const payOf = (key) => one(`SELECT method, verified_amount_cents, custody_state, reconciliation_status, tip_cents FROM payment_status WHERE route_stop_id = ?`, 'stp_' + key);
  const revOf = (key) => one(`SELECT amount_cents, received_cents, status, payment_method, payment_verification_source FROM revenue_entries WHERE order_id = ?`, 'ord_' + key);
  const openCustody = (key) => custodyOf(key).find((c) => c.status === 'OPEN' && c.held_by_kind === 'DRIVER');
  const verifyOpen = (key) => one(`SELECT COUNT(*) AS n FROM operator_obligations o JOIN revenue_entries r ON r.id = o.entity_id
    WHERE o.type = 'VERIFY_PAYMENT' AND o.completed_at IS NULL AND r.order_id = ?`, 'ord_' + key).n;

  ok('setup: each cash payment is an open custody row with the driver, and a ledger line awaiting confirmation',
    !!openCustody('counted') && revOf('counted').status === 'AWAITING_CONFIRMATION' && payOf('counted').custody_state === null,
    [custodyOf('counted'), revOf('counted')]);
  const soldBefore = revOf('counted').amount_cents, tipBefore = payOf('counted').tip_cents;
  const hadVerifyCard = verifyOpen('counted');

  /* 12. ONE I HAVE IT, CANONICAL ONCE. */
  const cid = openCustody('counted').id;
  const r1 = await call(backOffice, BRAY_T, '/api/operator/back-office', { custody: { settle: cid, to: 'OWNER' } });
  ok('12. I HAVE IT answers 200 and says the payment was counted in', r1.status === 200 && r1.data.moved === true && r1.data.payment_verified === true, r1);
  eq('    the payment is RECEIVED at the driver’s reported amount (canonical custody)',
    [payOf('counted').custody_state, payOf('counted').reconciliation_status, payOf('counted').verified_amount_cents],
    ['RECEIVED', 'RECONCILED', 29500]);
  eq('    the ledger line is RECEIVED, collected = reported, sold and method unchanged',
    [revOf('counted').status, revOf('counted').received_cents, revOf('counted').amount_cents, revOf('counted').payment_method],
    ['RECEIVED', 29500, soldBefore, 'CASH']);
  eq('    the tip is his and untouched', payOf('counted').tip_cents, tipBefore);
  const cust = custodyOf('counted');
  eq('    custody moved exactly once: the driver’s row settled, one row in the house',
    cust.map((c) => [c.held_by_kind, c.status]), [['DRIVER', 'SETTLED'], ['OWNER', 'OPEN']]);
  ok('    the house row carries the counted figure and names what it replaced',
    cust[1].amount_cents === 29500 && cust[1].amount_source === 'VERIFIED' && cust[1].supersedes_id === cid, cust[1]);
  ok('    the "confirm payment" obligation is discharged by it (it was open before)', hadVerifyCard >= 1 && verifyOpen('counted') === 0,
    [hadVerifyCard, verifyOpen('counted')]);
  ok('    the same end state the old two-step path produced (payment RECEIVED/RECONCILED, ledger CASH_COUNTED)',
    revOf('counted').payment_verification_source === 'CASH_COUNTED', revOf('counted'));

  /* 13. REPLAY IS IDEMPOTENT. */
  const snap = () => JSON.stringify([custodyOf('counted'), payOf('counted'), revOf('counted'),
    one(`SELECT COUNT(*) AS n FROM economic_corrections`).n, one(`SELECT COUNT(*) AS n FROM cash_custody`).n]);
  const before13 = snap();
  const r2 = await call(backOffice, BRAY_T, '/api/operator/back-office', { custody: { settle: cid, to: 'OWNER' } });
  ok('13. the same I HAVE IT again answers 200 "already", moving nothing', r2.status === 200 && r2.data.already === true && r2.data.moved === false, r2);
  eq('    nothing changed: custody, payment, ledger, history', snap(), before13);
  const again = await call(moneyTruthPost, BRAY_T, '/api/operator/money-truth', { action: 'VERIFY_PAYMENT', order_id: 'ord_counted',
    paid_cents: 29500, method: 'CASH', source: 'CASH_COUNTED', reason: 'said again' });
  ok('    and the typed confirmation of the same payment changes nothing (cannot double-collect)',
    again.status === 200 && again.data.changed === false && revOf('counted').received_cents === 29500, again);

  /* 12b. A CHECK IN HAND, the same one tap. */
  const rc = await call(backOffice, BRAY_T, '/api/operator/back-office', { custody: { settle: openCustody('check').id, to: 'OWNER' } });
  eq('12b. a check handed over: counted in once, method still CHECK',
    [rc.status, payOf('check').custody_state, revOf('check').status, revOf('check').payment_method, revOf('check').payment_verification_source],
    [200, 'RECEIVED', 'RECEIVED', 'CHECK', 'CHECK_IN_HAND']);

  /* 14. THE DISCREPANCY PATH. */
  const oc = openCustody('nofigure');
  const r3 = await call(backOffice, BRAY_T, '/api/operator/back-office', { custody: { settle: oc.id, to: 'OWNER' } });
  ok('14. no figure from the driver: I HAVE IT asks how much (409 AMOUNT_NEEDED, with what was owed) and moves nothing',
    r3.status === 409 && r3.error && r3.error.code === 'AMOUNT_NEEDED' && r3.error.expected_cents === 10900 &&
      !!openCustody('nofigure') && payOf('nofigure').custody_state === null, r3);
  const r4 = await call(backOffice, BRAY_T, '/api/operator/back-office', { custody: { settle: oc.id, to: 'OWNER', amount: '100' } });
  eq('    with Bray’s count ($100 of $109): counted in at $100, PARTIAL, the house holds $100',
    [r4.status, payOf('nofigure').custody_state, revOf('nofigure').received_cents, revOf('nofigure').status,
      custodyOf('nofigure').find((c) => c.held_by_kind === 'OWNER').amount_cents],
    [200, 'RECEIVED', 10000, 'PARTIAL', 10000]);
  const bad = await call(backOffice, BRAY_T, '/api/operator/back-office', { custody: { settle: openCustody('second').id, to: 'OWNER', amount: 'abc' } });
  ok('    a typed amount that is not money is refused, and nothing moves', bad.status === 400 && !!openCustody('second'), bad);
  /* A different amount before I HAVE IT: the typed confirmation is still there, and I HAVE IT does not overwrite it. */
  const sc = openCustody('second');
  const typed = await call(moneyTruthPost, BRAY_T, '/api/operator/money-truth', { action: 'VERIFY_PAYMENT', order_id: 'ord_second',
    paid_cents: 10000, method: 'CASH', source: 'CASH_COUNTED', reason: 'only $100 arrived' });
  const late = await call(backOffice, BRAY_T, '/api/operator/back-office', { custody: { settle: sc.id, to: 'OWNER' } });
  eq('    typed first ($100 of $109): PARTIAL stands; a later I HAVE IT on the same cash is a replay and overwrites nothing',
    [typed.status, late.status, late.data.already, revOf('second').received_cents, revOf('second').status, payOf('second').verified_amount_cents],
    [200, 200, true, 10000, 'PARTIAL', 10000]);
  /* And a correction after I HAVE IT still goes through the one writer, with its history. */
  const corr = await call(moneyTruthPost, BRAY_T, '/api/operator/money-truth', { action: 'VERIFY_PAYMENT', order_id: 'ord_counted',
    paid_cents: 25000, method: 'CASH', source: 'CASH_COUNTED', reason: 'recounted: $250' });
  ok('    a correction after I HAVE IT is recorded (PARTIAL $250) with its history row',
    corr.status === 200 && revOf('counted').received_cents === 25000 && revOf('counted').status === 'PARTIAL' &&
      one(`SELECT COUNT(*) AS n FROM economic_corrections WHERE field = 'received_cents' AND reason = 'recounted: $250'`).n === 1, corr);

  /* 3 (money). THE WARNING IS GONE WHEN THE MONEY IS BACK. */
  const open = await dayMoneyOpen(db, D);
  const close = await dayCloseFacts(db, D);
  ok('3. nothing is "cash still with a driver" any more', open.with_driver_deliveries === 0 && !/still with a driver/.test(close.words.money_back),
    [open.with_driver_deliveries, close.words.money_back]);
  const { backOfficeNeeds } = await import('../../functions/_lib/back-office.mjs');
  const needs = await backOfficeNeeds(db);
  ok('   and the CASH WITH DRIVER card has disappeared', !needs.some((n) => n.type === 'CASH_WITH_DRIVER'), needs.map((n) => n.type));
}

/* ======================================================================================== */
console.log('\n==== PART T: TODAY for a day that ran (in memory, the real handler) ====');
await partT().catch((e) => { failures += 1; console.log('FAIL part T threw: ' + ((e && e.stack) || e)); });

async function partT() {
  const W = await handlerWorld();
  const { raw, call, LYLE_T, BRAY_T, TS } = W;
  const { onRequestGet: todayGet } = await import('../../functions/api/operator/today.js');
  const D = businessToday();
  const LATER = addDays(D, 9);
  /* The day ran: every stop delivered and paid by Zelle (checked), the day closed, no departure recorded. */
  await W.deliveredDay(D, [
    { key: 'a', method: 'ZELLE', due: 29500, reported: 29500, reconciled: true },
    { key: 'b', method: 'ZELLE', due: 10900, reported: 10900, reconciled: true }
  ]);
  /* Pre-run cards for that day, and for a later day (the control). */
  for (const [id, type, date, summary] of [['obl_st_today', 'DAY_STAFFING', D, 'STAFFING READY — GETTING TIGHT — ' + D],
    ['obl_or_today', 'DRIVER_OUTREACH', D, 'Check who could drive: ZZ — ' + D],
    ['obl_st_later', 'DAY_STAFFING', LATER, 'FIND 1 MORE DRIVER — ' + LATER]]) {
    ins(raw, 'operator_obligations', { id, type, entity_type: 'delivery_day', entity_id: date, urgency: 'NORMAL',
      summary, detail: 'fixture', created_at: TS });
  }
  /* The staffing refresh must not be what clears them: it has just run. */
  ins(raw, 'operator_settings', { key: 'staffing_refresh_last', value_json: '{"runs":1}', updated_at: new Date().toISOString(), updated_by: 'TEST' });
  const t = (await call(todayGet, BRAY_T, '/api/operator/today')).data;
  const all = [...(t.needs_you || [])];
  const tj = (await call(todayGet, LYLE_T, '/api/operator/today')).data;
  const both = all.concat(tj.needs_you || []);
  const about = (date, type) => both.some((n) => n.obligation_type === type && String(n.entity_id) === date);
  ok('2. a day that ran does not keep its staffing card on TODAY', !about(D, 'DAY_STAFFING'), both.map((n) => n.type + ':' + (n.entity_id || '')));
  ok('   nor its "who could drive" outreach card', !about(D, 'DRIVER_OUTREACH'), both.map((n) => n.type + ':' + (n.entity_id || '')));
  ok('   control: a later day’s staffing card is still there', about(LATER, 'DAY_STAFFING'), both.map((n) => n.type + ':' + (n.entity_id || '')));
  const card = t.saturday && t.saturday.cycle;
  ok('   the day card is past the run: not DRIVER PHONES, and it is the day that ran',
    card && card.date === D && !/PHONE/.test(card.stage) && !/PHONE/.test(card.concern.head), card && [card.date, card.stage, card.concern.head]);
  ok('16. and with the money back and no departure recorded, Bray’s card is HOURS NEEDED with ENTER HOURS',
    card && card.concern.code === 'HOURS_NEEDED' && card.action && card.action.act === 'dm-hours' && card.action.driver === 'drv_cole' &&
      card.action.date === D, card && [card.concern.code, card.action]);
  const hoursCard = all.find((n) => n.type === 'PAY_HOURS_NEEDED');
  ok('   the list’s hours card knows its driver and day (it opens the hours sheet), and folds under the day card',
    hoursCard && hoursCard.hours_driver_id === 'drv_cole' && hoursCard.work_date === D && hoursCard.folded_under === 'DAY_CARD', hoursCard);
}

/* ======================================================================================== */
console.log('\n==== PART B: a confirmed driver with no truck, through the local server ====');
const liveResult = await partB().catch((e) => { failures += 1; console.log('FAIL part B threw: ' + ((e && e.stack) || e)); return null; });
if (liveResult && liveResult.notRun) console.log('PART B NOT RUN: ' + liveResult.notRun);

async function partB() {
  const { emptyDays } = await import('../fixture-day.mjs');
  const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
  const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
  const req = async (path, opts = {}) => {
    const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json', ...(opts.headers || {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined });
    let j = null; try { j = await res.json(); } catch { j = null; }
    return { status: res.status, data: j && j.data !== undefined ? j.data : j };
  };
  const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
  if (health !== 200) return { notRun: 'no dev server on ' + API };
  const stamp = String(Date.now()).slice(-6);
  const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9530, count: 1 });
  const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Nocar Driver ' + stamp,
    phone: '(555) 015-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: false } });
  ok('B setup: a trained driver with no truck at all', drv.status === 200 && drv.data.driver_id, drv.data);
  const av = await req('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id, response: 'YES' } });
  ok('B setup: he said yes', av.status === 200, av.data);
  for (const i of [0, 1]) {
    const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dp1-nocar-' + stamp + '-' + i,
      customer_name: 'ZZ Nocar Customer' + i + ' ' + stamp, phone: '(555) 016-' + String(1000 + Number(stamp.slice(-3)) + i).slice(-4),
      address: (410 + i) + ' Invented Nocar Ln, Cumming', service: 'STACKED', requested_date: DAY,
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    ok('B setup: an order', o.status === 200 && o.data.order_id, o.data);
  }
  /* The orders are answered first, so the card is about drivers, not thank-you texts. */
  const due = ((await req('/api/operator/messages-due')).data.due || [])
    .filter((m) => m.kind === 'ACKNOWLEDGMENT' && m.delivery_date === DAY);
  for (const m of due) {
    await req('/api/operator/messages-due', { body: { order_id: m.order_id, type: m.type, body_text: m.suggested_text,
      idempotency_key: 'dp1-nocar-ack-' + m.order_id } });
  }
  const sd = await req('/api/operator/staffing-decision?date=' + DAY, { headers: { 'X-HSF-Test-Road': '1' } });
  const st = (sd.data && sd.data.staffing) || {};
  const mine = (st.crew_truck_needed || []).some((x) => x.driver_id === drv.data.driver_id);
  ok('15. the staffing answer names him as a confirmed driver the plan needs and cannot route',
    sd.status === 200 && (mine || st.state === 'REQUIRED'), { state: st.state, crew: st.crew_truck_needed, words: st.words });
  ok('    and its words never say STAFFING READY', !/STAFFING READY/.test(String(st.words && st.words.headline)), st.words);
  const t = (await req('/api/operator/today?focus=' + DAY)).data || {};
  const c = t.saturday && t.saturday.cycle;
  ok('    TODAY’s card for that day is not ready before any plan exists (drivers step, not ROUTES/READY)',
    c && c.stage === 'DRIVERS_NEEDED' && c.state !== 'DONE' && !(c.done || []).includes('DRIVERS_CONFIRMED'), c && [c.stage, c.state, c.concern && c.concern.head]);
  if (mine) {
    ok('    it says he has no truck, and its action adds his truck', /NO TRUCK TO PLAN WITH/.test(c.concern.head) &&
      c.action && c.action.act === 'fix-truck' && c.action.id === drv.data.driver_id, c && [c.concern, c.action]);
    const ov = (await req('/api/operator/outreach?date=' + DAY)).data || {};
    ok('    and the staffing sheet’s line does not say "Staffing ready"', !/Staffing ready/.test(String(ov.lyle)), ov.lyle);
  }
  return {};
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
