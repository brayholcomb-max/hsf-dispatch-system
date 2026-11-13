/* THE FRIDAY CONTROL FLOW AND THE ONE READINESS SUMMARY (owner-review-train-3, 2026-10-08).
 *
 *   PART A (pure)   saturdayReadiness / dayCycle over hand-built facts. A day is SATURDAY READY only when every
 *                   gate is done: orders valid, long-distance fees settled (nothing to text, nothing waiting),
 *                   enough drivers (the one adapter), trucks known, plan approved and sent, the day-before customer
 *                   texts handled, the driver group text AND Lyle's text sent for the plan as it now stands, the
 *                   phones ready. Each gate is flipped alone and must change the answer; weather and history never
 *                   do; an unknown is never ready.
 *   PART F (pure)   the fee states the Friday flow must represent, with Colin (a $20 fee, Suwanee, 51 minutes):
 *                   FEE TO TEXT, WAITING FOR ANSWER, ACCEPTED, DECLINED FEE, DECLINED TOTAL, NO RESPONSE.
 *   PART W (pure)   the flow's five words, in order, and that the day quiets down as it completes; the delivery
 *                   morning's plan lines (who comes first, who reloads, who leaves when, who returns when).
 *   PART L (live)   the same fee states from real records on the local server (orders, fee texts, outcomes), read
 *                   through TODAY's own day card. NOT RUN when no server answers.
 *
 *   node tests/backend/saturday-readiness.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { dayCycle, saturdayReadiness, flowStageWords, driverCoverage, dayPlanLines, STAGES, orderGates } from '../../functions/_lib/day-cycle.mjs';
import { emptyDays } from '../fixture-day.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 700)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const LYLE = 'OPERATOR', BRAY = 'BRAY';
const T = '2031-05-15';                  // a Thursday
const FRI = '2031-05-16', SAT = '2031-05-17';
const NOW = FRI;                         // "today" is Friday: Saturday is tomorrow

/* A Saturday that is READY in every way. Each case changes one fact. */
const PACKET_SENT = { state: 'SENT', all_sent: true, kinds: { DRIVER_GROUP: 'SENT', LYLE: 'SENT' } };
const ready = (over = {}) => ({
  date: SAT,
  orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [] },
  staffing: { known: true, fresh: true, state: 'ENOUGH', required_more: 0, confirmed: 2, to_ask: [] },
  routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false, open_driver: null },
  texts: { known: true, owed: 0 },
  trucks: { unknown: [] },
  packet: PACKET_SENT,
  phones: [{ driver_id: 'a', driver_name: 'ZZ Arlo Pemberton', ready: true }, { driver_id: 'q', driver_name: 'ZZ Quill Ashby', ready: true }],
  closeout: { unfinished: 0 }, money: null, settlement: null,
  ...over
});
const cyc = (f, viewer = LYLE, today = NOW) => dayCycle(f, { viewer, today });
const rd = (f, today = NOW) => saturdayReadiness(f, { today });
const gate = (r, key) => r.gates.find((g) => g.key === key);

console.log('\n==== PART A: SATURDAY READY only when every gate is done ====');
{
  const r = rd(ready());
  eq('everything done: SATURDAY READY', [r.ready, r.stage, r.open_gates], [true, 'SATURDAY READY', []]);
  const c = cyc(ready());
  eq('  the day card says it, with nothing to press', [c.stage, c.concern.head, c.action, c.readiness.ready, c.flow.words], ['READY_FOR_TOMORROW', 'SATURDAY READY', null, true, 'SATURDAY READY']);
  eq('  the gates, in the order the owner reads them', r.gates.map((g) => g.key), ['ORDERS_VALID', 'FEES_RESOLVED', 'DRIVERS_ENOUGH', 'TRUCKS_KNOWN', 'PLAN_SENT', 'CUSTOMER_TEXTS', 'PACKET_SENT', 'PHONES_READY']);

  const flip = (what, over, openKey, word) => {
    const x = rd(ready(over));
    ok(what + ': not ready, the open gate is ' + openKey, !x.ready && x.open_gates.includes(openKey) && !gate(x, openKey).done, x.open_gates);
    if (word) eq('  and the flow word is ' + word, x.stage, word);
  };
  flip('an unpriced order', { orders: { n: 5, acks_owed: [], unpriced: [{ order_id: 'o1', reason: 'NO_PRICE' }], fee_open: [], fee_rows: [] } }, 'ORDERS_VALID', 'BLOCKERS');
  flip('a thank-you owed on a new order', { orders: { n: 5, acks_owed: [{ order_id: 'o1', type: 'ACK_SENT' }], unpriced: [], fee_open: [], fee_rows: [] } }, 'ORDERS_VALID', 'BLOCKERS');
  flip('a fee text still to send', { orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [{ order_id: 'o1', first_name: 'Colin', phase: 'TEXT', fee_cents: 2000, road_minutes: 51 }] } }, 'FEES_RESOLVED', 'BLOCKERS');
  flip('a fee waiting for an answer', { orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [{ order_id: 'o1', first_name: 'Colin', phase: 'WAITING', fee_cents: 2000, road_minutes: 51 }] } }, 'FEES_RESOLVED', 'BLOCKERS');
  /* Once the routes are sent they are the authority (the three driver steps are done), so "not enough drivers"
     is a fact about a day that has not been sent. */
  flip('not enough drivers (the staffing answer says more are needed)', { staffing: { known: true, fresh: true, state: 'REQUIRED', required_more: 1, confirmed: 1, to_ask: [] },
    routes: { n: 0, approved: 0, stops: 0, terminal: 0, closed: 0, departed: 0, reapprove_open: false } }, 'DRIVERS_ENOUGH', 'BLOCKERS');
  flip('a driver on the sent day with no truck size', { trucks: { unknown: [{ driver_id: 'q', name: 'ZZ Quill Ashby' }] } }, 'TRUCKS_KNOWN', 'BLOCKERS');
  flip('a plan not yet sent', { routes: { n: 2, approved: 0, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false } }, 'PLAN_SENT');
  flip('the day changed after it was sent (send it again)', { routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: true } }, 'PLAN_SENT', 'READY TO SEND');
  flip('day-before customer texts still owed', { texts: { known: true, owed: 3 } }, 'CUSTOMER_TEXTS', 'CUSTOMER TEXTS');
  flip('neither driver or Lyle text sent', { packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' } } }, 'PACKET_SENT', 'DRIVER & LYLE TEXTS');
  flip('only the driver group text sent', { packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'SENT', LYLE: 'NOT_SENT' } } }, 'PACKET_SENT', 'DRIVER & LYLE TEXTS');
  flip('a sent packet that is STALE, NEW PLAN does not count', { packet: { state: 'STALE_NEW_PLAN', all_sent: false, kinds: { DRIVER_GROUP: 'STALE_NEW_PLAN', LYLE: 'SENT' } } }, 'PACKET_SENT', 'DRIVER & LYLE TEXTS');
  flip('a phone that is not ready', { phones: [{ driver_id: 'a', driver_name: 'ZZ Arlo Pemberton', ready: true }, { driver_id: 'q', driver_name: 'ZZ Quill Ashby', ready: false, owner: LYLE }] }, 'PHONES_READY', 'DRIVER & LYLE TEXTS');

  console.log('\n-- unknown is never ready --');
  ok('a packet that could not be read is not ready', !rd(ready({ packet: null })).ready && gate(rd(ready({ packet: null })), 'PACKET_SENT').state === 'UNKNOWN');
  ok('texts that could not be read are not ready', !rd(ready({ texts: { known: false, owed: 0 } })).ready);
  ok('orders that could not be read are not ready', !rd(ready({ orders: null })).ready);

  console.log('\n-- weather and non-critical history never block --');
  const noisy = ready({ weather: 'Rain after 2 PM', history: { old_days_unclosed: 3 }, money: { money_back: false }, settlement: null,
    orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [{ order_id: 'old', first_name: 'Old', phase: 'ACCEPTED', fee_cents: 2000, road_minutes: 51 }] } });
  eq('an accepted fee, a weather line, unclosed old days and open old money: still ready', rd(noisy).ready, true);
  ok('the readiness code does not know the word weather', !/weather/i.test(readFileSync(new URL('../../functions/_lib/day-cycle.mjs', import.meta.url), 'utf8').split('THE ONE READINESS SUMMARY')[1].split('export function saturdayReadiness')[0].replace(/^[\s\S]*?\*\//, '').replace(/\/\*[\s\S]*?\*\//g, '')));

  console.log('\n-- the one adapter for drivers (swap for CAN_DRIVE) --');
  eq('driverCoverage returns the three driver steps', driverCoverage(ready()).map((s) => s.state), ['DONE', 'DONE', 'DONE']);
  const src = readFileSync(new URL('../../functions/_lib/day-cycle.mjs', import.meta.url), 'utf8');
  eq('driver coverage is read in exactly two places, both through the adapter (the cycle and the summary)', (src.match(/= driverCoverage\(f\)/g) || []).length, 2);
  eq('  and the staffing-state reader is called from the adapter alone (its definition and that one call)', (src.match(/\bstepsDrivers\(f\)/g) || []).length, 2);
}

console.log('\n==== PART R: a referral whose referrer is not driving is a BLOCKER (ops-release-3) ====');
{
  const ref = [{ order_id: 'ord_ref1', customer_name: 'ZZ Pat Smith', driver_name: 'ZZ Casey Ames', driver_first: 'Casey' }];
  const f = ready({ orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [], referrals_open: ref } });
  const r = rd(f);
  eq('an open REFERRER_NOT_DRIVING stops SATURDAY READY at the first word (BLOCKERS)', [r.ready, r.flow_at, r.open_gates], [false, 0, ['ORDERS_VALID']]);
  eq('  the gate says how many', gate(r, 'ORDERS_VALID').referrals_not_driving, 1);
  const c = cyc(f);
  eq('  the day card is about him: ask Casey, then open that day\'s drivers', [c.concern.code, c.concern.order_id, c.action && c.action.act, c.flow.words],
    ['REFERRER_NOT_DRIVING', 'ord_ref1', 'outreach-open', 'BLOCKERS']);
  ok('  and says the customer and the driver', /CASEY/.test(c.concern.head) && /PAT SMITH/.test(c.concern.head), c.concern.head);
  eq('  resolved (he drives, or the owner overrode): READY again', rd(ready({ orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [], referrals_open: [] } })).ready, true);
}

console.log('\n==== PART F: the fee flow, with Colin (a $20 fee, Suwanee, 51 minutes) ====');
const colin = (phase, extra = {}) => ({ order_id: 'o_colin', first_name: 'Colin', phase, fee_cents: 2000, road_minutes: 51, outcome: null, ...extra });
const withFee = (row) => ready({ orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [row] } });
{
  const t = cyc(withFee(colin('TEXT')));
  eq('FEE TO TEXT: ORDERS stage, the head names him and the fee, one button opens his fee text', [t.stage, t.concern.code, t.concern.head, t.action.label, t.action.act, t.action.id],
    ['ORDERS', 'FEE_TEXT_TO_SEND', 'TEXT COLIN THE FEE · $20', 'TEXT COLIN', 'fee-text-open', 'o_colin']);
  ok('  in words: 51 minutes away, not confirmed until he answers', /51 minutes away/.test(t.concern.says) && /not confirmed until they answer/.test(t.concern.says), t.concern.says);
  eq('  readiness: BLOCKERS, one fee text to send', [t.flow.words, gate(t.readiness, 'FEES_RESOLVED').to_text, t.readiness.ready], ['BLOCKERS', 1, false]);

  const w = cyc(withFee(colin('WAITING')));
  eq('WAITING FOR ANSWER: the head, and ONE button that opens the sheet (never records an answer)', [w.concern.code, w.concern.head, w.action.label, w.action.act],
    ['FEE_WAITING_FOR_ANSWER', 'WAITING ON COLIN · $20 FEE', 'WHAT DID COLIN SAY', 'fee-text-open']);
  eq('  readiness: still BLOCKERS, one waiting', [w.flow.words, gate(w.readiness, 'FEES_RESOLVED').waiting], ['BLOCKERS', 1]);

  const a = cyc(withFee(colin('ACCEPTED', { outcome: 'ACCEPTED' })));
  eq('ACCEPTED: the fee is settled; the day moves on (nothing about Colin on the card), SATURDAY READY', [a.stage, a.concern.head, a.readiness.ready], ['READY_FOR_TOMORROW', 'SATURDAY READY', true]);

  for (const [phase, head] of [['DECLINED_FEE', 'COLIN SAID NO TO THE FEE'], ['DECLINED_TOTAL', 'COLIN SAID NO TO THE TOTAL'], ['NO_RESPONSE', 'NO ANSWER FROM COLIN']]) {
    const d = cyc(withFee(colin(phase, { outcome: phase })));
    eq(phase + ': an order to DECIDE (not a fee text to send): the head, one button to the order', [d.stage, d.concern.code, d.concern.head, d.action.act, d.action.id, d.action.label],
      ['ORDERS', 'FEE_DECISION', head, 'order-edit', 'o_colin', 'OPEN THE ORDER']);
    eq('  the fee gate is resolved (nothing to text, nothing waiting); the order gate is not, so the day is not ready', [gate(d.readiness, 'FEES_RESOLVED').done, gate(d.readiness, 'ORDERS_VALID').done, d.readiness.ready], [true, false, false]);
    eq('  the flow word stays BLOCKERS', d.flow.words, 'BLOCKERS');
  }
  const priority = cyc(ready({ orders: { n: 5, acks_owed: [{ order_id: 'x', type: 'ACK_SENT' }], unpriced: [], fee_open: [],
    fee_rows: [colin('DECLINED_FEE', { outcome: 'DECLINED_FEE' }), colin('WAITING', { order_id: 'o2', first_name: 'Dariela' }), colin('TEXT', { order_id: 'o3', first_name: 'Quillan' })] } }));
  eq('with several, the fee text to send comes first, then the one waiting, then the decision', priority.concern.code, 'FEE_TEXT_TO_SEND');
  const two = cyc(ready({ orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [colin('TEXT'), colin('TEXT', { order_id: 'o2', first_name: 'Dariela' })] } }));
  eq('two fee texts to send: counted, and the first is opened', [two.concern.head, two.action.id], ['2 FEE TEXTS TO SEND', 'o_colin']);
  const legacy = cyc(ready({ orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [{ order_id: 'o9' }] } }));
  eq('facts that predate the fee flow keep their old card', [legacy.concern.code, legacy.action.act], ['ORDERS_TO_ANSWER', 'distance-open']);
  eq('the owner split: Bray sees the fee text and keeps the button (said, never a lock)', (() => { const b = cyc(withFee(colin('TEXT')), BRAY); return [b.action && b.action.act, b.owner]; })(), ['fee-text-open', LYLE]);
  eq('orderGates exposes accepted rows for the report', orderGates(withFee(colin('ACCEPTED', { outcome: 'ACCEPTED' }))).accepted.length, 1);
}

console.log('\n==== PART W: five words, in order, quieter as it completes ====');
{
  eq('the words', flowStageWords(SAT), ['BLOCKERS', 'READY TO SEND', 'CUSTOMER TEXTS', 'DRIVER & LYLE TEXTS', 'SATURDAY READY']);
  eq('thirteen cycle steps, the driver and Lyle texts one of them, between the customer texts and the phones', [STAGES.length, STAGES.indexOf('DRIVER_LYLE_PACKET') - STAGES.indexOf('CUSTOMER_TEXTS_SENT'), STAGES.indexOf('DRIVER_PHONES_READY') - STAGES.indexOf('DRIVER_LYLE_PACKET')], [13, 1, 1]);
  const steps = [
    ['BLOCKERS', ready({ orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [colin('TEXT')] } })],
    ['READY TO SEND', ready({ routes: { n: 2, approved: 0, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false }, preflight: { blockers: 0 } })],
    ['CUSTOMER TEXTS', ready({ texts: { known: true, owed: 3 } })],
    ['DRIVER & LYLE TEXTS', ready({ packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' } } })],
    ['SATURDAY READY', ready()]
  ];
  const seen = [];
  for (const [word, f] of steps) { const c = cyc(f); seen.push(c.flow.words); ok('the card reads ' + word + ' (stage ' + c.stage + ')', c.flow.words === word && c.stage_words === word, [c.flow, c.stage_words]); }
  eq('so TODAY walks them in this order', seen, ['BLOCKERS', 'READY TO SEND', 'CUSTOMER TEXTS', 'DRIVER & LYLE TEXTS', 'SATURDAY READY']);
  ok('the flow index only ever increases as tasks complete', steps.every(([, f], i) => i === 0 || cyc(f).flow.at > cyc(steps[i - 1][1]).flow.at));
  const blocked = cyc(ready({ routes: { n: 2, approved: 0, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false }, preflight: { blockers: 2, says: 'two things' } }));
  eq('a plan with blockers is BLOCKERS, not READY TO SEND', [blocked.concern.code, blocked.flow.words], ['ROUTES_BLOCKED', 'BLOCKERS']);
  const two = cyc(ready({ packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'SENT', LYLE: 'NOT_SENT' } } }));
  eq('the packet stage: one button to the texts, "1 of 2 sent"', [two.concern.head, two.action.act, two.action.date], ['1 OF 2 DRIVER & LYLE TEXTS SENT', 'day-packet', SAT]);
  eq('  it is Bray\'s step and Lyle keeps the button', [two.owner, cyc(ready({ packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' } } }), LYLE).action.act], [BRAY, 'day-packet']);
  const stale = cyc(ready({ packet: { state: 'STALE_NEW_PLAN', all_sent: false, kinds: { DRIVER_GROUP: 'STALE_NEW_PLAN', LYLE: 'STALE_NEW_PLAN' } } }));
  /* crew-text-1: a stale crew text is re-offered as only what changed; Lyle's alone keeps the old words. */
  eq('a stale crew text says so', [stale.concern.head, stale.concern.code], ['TEXT THE CREW WHAT CHANGED FOR SATURDAY', 'PACKET_STALE']);
  const lyleStale = cyc(ready({ packet: { state: 'STALE_NEW_PLAN', all_sent: false, kinds: { DRIVER_GROUP: 'SENT', LYLE: 'STALE_NEW_PLAN' } } }));
  eq('  a stale Lyle text alone says so', [lyleStale.concern.head, lyleStale.concern.code], ['TEXTS STALE, NEW PLAN', 'PACKET_STALE']);
  const changing = cyc(ready({ packet: { state: 'PLAN_CHANGING', all_sent: false, kinds: { DRIVER_GROUP: 'PLAN_CHANGING', LYLE: 'PLAN_CHANGING' } } }));
  const changingBray = cyc(ready({ packet: { state: 'PLAN_CHANGING', all_sent: false, kinds: { DRIVER_GROUP: 'PLAN_CHANGING', LYLE: 'PLAN_CHANGING' } } }), BRAY);
  eq('a changing plan sends Bray to the routes first (Lyle sees it waiting on Bray)', [changingBray.concern.code, changingBray.action.act, changing.waiting_on], ['PACKET_PLAN_CHANGING', 'go-routes', 'BRAY']);
  const far = cyc(ready({ packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' } } }), LYLE, T);
  ok('a far-off day does not ask for the texts yet', far.stage !== 'DRIVER_LYLE_PACKET' && !far.readiness.ready, [far.stage, far.concern.head]);
  const dayOf = cyc(ready({ packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' } } }), LYLE, SAT);
  ok('on the delivery day itself the texts are no longer a card', dayOf.stage !== 'DRIVER_LYLE_PACKET', dayOf.stage);

  console.log('\n-- the delivery morning: from the plan, no new screen --');
  const planLines = dayPlanLines({ assignments: [
    { driver_id: 'b', driver_name: 'Wren Hale', starts_at_barn: '8:15 AM', finishes: '12:05 PM', load_segments: [{ segment: 1, is_reload: false, at_home_base: true, loading_starts: '8:15 AM', leaves_barn: '8:35 AM', back_at_barn: '12:05 PM' }] },
    { driver_id: 'a', driver_name: 'ZZ Lowell Ashby', starts_at_barn: '7:30 AM', finishes: '1:40 PM', load_segments: [
      { segment: 1, is_reload: false, at_home_base: true, loading_starts: '7:30 AM', leaves_barn: '7:50 AM', back_at_barn: '10:40 AM' },
      { segment: 2, is_reload: true, at_home_base: true, loading_starts: '10:40 AM', leaves_barn: '11:05 AM', back_at_barn: '1:20 PM' }] }] });
  /* The barn time is the TOLD one (operator-walkthrough-fixes-1): the plan's start a quarter down, 15 earlier; the plan's own
     start rides beside it. */
  eq('earliest arrival first, with the told barn time and the plan\'s own times', planLines.map((l) => [l.first_name, l.barn_at, l.plan_barn_at, l.out_at, l.reloads.map((r) => r.at + '>' + r.out_at), l.back_at]),
    [['Lowell', '7:15 AM', '7:30 AM', '7:50 AM', ['10:40 AM>11:05 AM'], '1:20 PM'], ['Wren', '8:00 AM', '8:15 AM', '8:35 AM', [], '12:05 PM']]);
  const morning = cyc(ready({ day_plan: planLines, routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false }, packet: undefined }), LYLE, SAT);
  eq('the morning card carries the plan lines (and only on the day itself)', [!!morning.plan_today, morning.plan_today && morning.plan_today[0].first_name, cyc(ready({ day_plan: planLines }), LYLE, NOW).plan_today], [true, 'Lowell', null]);
}

/* ======================================================================================== */
console.log('\n==== PART L: the fee states from real records ====');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN: no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
async function req(path, { method, body = null, headers = {} } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let d = null; try { d = JSON.parse(text); } catch { d = text; }
  return { status: r.status, data: d };
}
const stamp = String(Date.now()).slice(-6);
const days = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6641, count: 7 });
/* operator-release-b-3 (owner 2026-10-12): while a far order's confirmation is unsent it carries the fee, and the day card names the
   CONFIRMATION (FEE_IN_CONFIRMATION). The separate fee text (FEE_TEXT_TO_SEND) is the path for an order confirmed before its drive was known,
   so these fixtures are confirmed by phone first unless a case is about the unsent confirmation. */
const confirmByPhone = (id) => req('/api/operator/messages-due', { body: { order_id: id, type: 'ACK_SENT', action: 'ALREADY_HANDLED', channel: 'CALL', note: 'phoned the customer', idempotency_key: 'srd-ack-' + id } });
const colinOn = async (date, tag, { confirm = true } = {}) => {
  const r = await req('/api/operator/orders', { headers: { 'X-HSF-Test-Road-Minutes': '51', 'X-HSF-Test-Road-Miles': '36' },
    body: { source_type: 'MANUAL', source_key: 'srd-' + tag + stamp, customer_name: 'Colin Zzsuwanee' + tag + stamp, phone: '(555) 019-' + String(stamp).slice(-4),
      address: '5 Invented Suwanee Ridge ' + tag + stamp + ', Suwanee, GA', service: 'STACKED', requested_date: date, source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = r.data && r.data.order_id;
  if (id && confirm) await confirmByPhone(id);
  return id;
};
const dayCardOf = async (date) => { const t = (await req('/api/operator/today?focus=' + date)).data; return (t && t.saturday && t.saturday.cycle) || null; };
const fee = (body) => req('/api/operator/delivery-fee', { body });
{
  const [D1, D2, D3, D4, D5, D6, D7] = days;
  const o1 = await colinOn(D1, 'a', { confirm: false });
  let c = await dayCardOf(D1);
  eq('a far order whose confirmation is unsent: ONE thing, the confirmation with the fee ($20, 51 minutes), counted once',
    [c.concern.code, c.concern.head, c.concern.count, c.action.act, c.action.id, c.action.mtype, c.owner, c.flow.words],
    ['FEE_IN_CONFIRMATION', 'TEXT COLIN THE CONFIRMATION, WITH THE FEE \u00b7 $20', 1, 'msg-open', o1, 'ACK_SENT', 'OPERATOR', 'BLOCKERS']);
  ok('  and the day is not ready: the fee gate holds until the customer answers it', c.readiness.ready === false && gate(c.readiness, 'FEES_RESOLVED').to_text === 1, c.readiness.gates);
  await confirmByPhone(o1);
  c = await dayCardOf(D1);
  eq('confirmed by phone before the fee was texted: a far order with no fee text sent: FEE TO TEXT, $20, 51 minutes', [c.concern.code, c.concern.head, c.action.act, c.action.id, c.flow.words], ['FEE_TEXT_TO_SEND', 'TEXT COLIN THE FEE · $20', 'fee-text-open', o1, 'BLOCKERS']);
  ok('  and the day is not ready', c.readiness.ready === false && gate(c.readiness, 'FEES_RESOLVED').to_text === 1, c.readiness.gates);
  const sent = await fee({ action: 'SENT', order_id: o1 });
  ok('  the fee text is recorded as sent at the policy fee', sent.status === 200 && sent.data.quoted_fee_cents === 2000, sent.data);
  c = await dayCardOf(D1);
  eq('WAITING FOR ANSWER', [c.concern.code, c.concern.head, c.action.label, c.action.act], ['FEE_WAITING_FOR_ANSWER', 'WAITING ON COLIN · $20 FEE', 'WHAT DID COLIN SAY', 'fee-text-open']);
  const acc = await fee({ action: 'OUTCOME', order_id: o1, outcome: 'ACCEPTED' });
  c = await dayCardOf(D1);
  ok('ACCEPTED: the fee is on the order and the card moves past the fee (the new order\'s thank-you is a different thing)', acc.status === 200 && !/^FEE_/.test(c.concern.code) && gate(c.readiness, 'FEES_RESOLVED').done, [c.concern, c.readiness.gates.map((g) => g.key + ':' + g.state)]);

  for (const [date, tag, outcome, head] of [[D2, 'b', 'DECLINED_FEE', 'COLIN SAID NO TO THE FEE'], [D3, 'c', 'DECLINED_TOTAL', 'COLIN SAID NO TO THE TOTAL'], [D4, 'd', 'NO_RESPONSE', 'NO ANSWER FROM COLIN']]) {
    const o = await colinOn(date, tag);
    await fee({ action: 'SENT', order_id: o });
    const r = await fee({ action: 'OUTCOME', order_id: o, outcome });
    const d = await dayCardOf(date);
    eq(outcome + ': an order to decide, one button to the order; not a fee text, not waiting', [r.status, d.concern.code, d.concern.head, d.action.act, d.action.id, gate(d.readiness, 'FEES_RESOLVED').done], [200, 'FEE_DECISION', head, 'order-edit', o, true]);
  }
  const oIn = await colinOn(D5, 'e');
  await colinOn(D5, 'f');
  const two = await dayCardOf(D5);
  eq('two far orders on one day, neither texted', [two.concern.code, two.concern.head], ['FEE_TEXT_TO_SEND', '2 FEE TEXTS TO SEND']);
  const [fa, fb] = [await colinOn(D7, 'g', { confirm: false }), await colinOn(D7, 'h', { confirm: false })];
  const folded2 = await dayCardOf(D7);
  eq('two far orders on one day, both confirmations unsent: one stage, two confirmations carrying a fee',
    [folded2.concern.code, folded2.concern.head, folded2.concern.count], ['FEE_IN_CONFIRMATION', '2 CONFIRMATIONS TO SEND, WITH A FEE', 2]);
  ok('(the order ids exist)', !!fa && !!fb);
  const none = await dayCardOf(D6);
  ok('a day with nothing on it has no fee state', none && none.empty === true, none && none.concern);
  ok('(the order ids exist)', !!oIn);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
