/* ONE DRIVER PAY ANSWER (OS1-C, 2026-09-27).
 *
 * Three places answered "what do we owe this driver for this day": the day review, the money
 * screen and the back-office ledger. The review re-derived hours on its own, counted bonuses by
 * review date and never read an approved adjustment, so it could print a different total from the
 * screen Bray pays from. This suite pins them to one answer, per driver, field for field:
 * minutes paid, hourly rate used, base, bonuses, adjustments, total owed and PAID/UNPAID, with
 * tips beside it and never inside it. It also pins the pay text Bray copies and sends.
 *
 * M-tier: the real schema in memory, the real `_lib` and the real back-office handler.
 *
 *   node tests/backend/pay-one-answer.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { dayMoney, payText } from '../../functions/_lib/day-money.mjs';
import { dayReview } from '../../functions/_lib/day-review.mjs';
import { peopleToPay, releasePayForRoute, routePayReadiness, owedFrom } from '../../functions/_lib/back-office.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { onRequestPost as backOfficePost } from '../../functions/api/operator/back-office.js';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const DAY = '2031-05-17';           // a Saturday, far in the future; the DB is private
const TS = '2031-05-17T20:00:00.000Z';
const { raw, db } = freshDb();

/* The rate is read back from what the fixture wrote, never typed into an assertion. */
ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1650, created_at: TS });
const RATE = raw.prepare(`SELECT driver_hourly_cents AS c FROM standards_revisions WHERE active = 1`).get().c;

const BRAY = 'hsfo_test_bray_payone';
ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY), active: 1, created_at: TS });

/* Four drivers, four shapes of the same question. */
const DRIVERS = [
  { id: 'drv_arlo', name: 'ZZ Arlo Pemberton', minutes: 336, closeGap: 336, release: true, bonus: true, tip: 2000 },
  { id: 'drv_quill', name: 'ZZ Quill Ashby', minutes: 290, closeGap: 290, calculate: { adjustment: '-5.00', reason: 'started late' } },
  { id: 'drv_wren', name: 'ZZ Wren Hollister', minutes: null, closeGap: 250 },           // closed, no work row yet
  { id: 'drv_birch', name: 'ZZ Birch Calloway', minutes: null, closeGap: null }          // never closed the day
];
let n = 0;
for (const d of DRIVERS) {
  ins(raw, 'drivers', { id: d.id, display_name: d.name, phone: '(555) 010-01' + String(10 + n), active: 1,
    role: 'DRIVER', created_at: TS, updated_at: TS });
  const rid = 'rte_' + d.id;
  ins(raw, 'routes', { id: rid, route_date: DAY, driver_id: d.id, status: 'APPROVED', data_mode: 'PRODUCTION',
    created_at: TS, updated_at: TS });
  const oid = 'ord_' + d.id, sid = 'stp_' + d.id;
  ins(raw, 'orders', { id: oid, customer_name: 'ZZ Customer ' + d.name.split(' ')[1], canonical_key: oid,
    amount_due_cents: 29500 + n * 100, order_status: 'COMPLETED', archived_at: null, pre_cutover: 0,
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: oid, stop_sequence: 1, status: 'COMPLETE',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'payment_status', { route_stop_id: sid, method: 'CASH', verified_amount_cents: 29500 + n * 100,
    tip_cents: d.tip || 0, reconciliation_status: 'RECONCILED', custody_state: 'RECEIVED', updated_at: TS });
  if (d.closeGap) {
    const dep = new Date(Date.parse('2031-05-17T12:00:00.000Z')).toISOString();
    const close = new Date(Date.parse(dep) + d.closeGap * 60000).toISOString();
    ins(raw, 'route_departures', { id: 'dep_' + d.id, route_id: rid, driver_id: d.id, delivery_date: DAY,
      departed_at: dep, created_at: TS, updated_at: TS });
    ins(raw, 'route_day_close', { route_id: rid, driver_id: d.id, delivery_date: DAY, return_kind: 'BARN',
      return_at: close, closed_at: close, closed_by: d.id, recorded_late: 0, stops_total: 1, stops_settled: 1,
      money_handoff: 'DONE', created_at: TS });
  }
  if (d.minutes) {
    ins(raw, 'employee_work', { id: 'wrk_' + d.id, driver_id: d.id, work_date: DAY, minutes: d.minutes,
      route_id: rid, day_close_id: rid, source: 'APP_DERIVED', evidence: 'OBSERVED', status: 'RECORDED',
      data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  }
  if (d.bonus) {
    ins(raw, 'review_events', { id: 'rv_' + d.id, source: 'GOOGLE', rating: 5, confirmed_date: DAY, imported_at: TS });
    ins(raw, 'review_matches', { id: 'mt_' + d.id, review_event_id: 'rv_' + d.id, driver_id: d.id, order_id: oid,
      status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: TS });
    ins(raw, 'driver_bonuses', { id: 'bn_' + d.id, review_match_id: 'mt_' + d.id, driver_id: d.id,
      amount_cents: 500, status: 'EARNED', created_at: TS });
  }
  n += 1;
}

const call = async (token, body) => {
  const res = await backOfficePost({
    request: new Request('https://x/api/operator/back-office', { method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    env: { HSF_DB: db }, params: {}, waitUntil: () => {}
  });
  const j = await res.json();
  return { status: res.status, body: j.data || j };
};

/* Arlo's pay is released the way the driver's own close releases it; Quill's is calculated by Bray
   with an approved adjustment, through the real handler. */
const rel = await releasePayForRoute(db, 'rte_drv_arlo', { now: TS });
ok('setup: Arlo’s pay was released', rel.created === true, rel);
const calc = await call(BRAY, { calculate: 'wrk_drv_quill', adjustment: '5.00', adjustment_reason: 'started late' });
ok('setup: Quill’s pay was calculated with an adjustment', calc.status === 200 && calc.body.compensation_id, calc);
/* The handler takes a positive figure; an approved deduction is stored negative by the ledger's
   own column. Written once, as the back office would after a person approved it. */
raw.prepare(`UPDATE employee_compensation SET adjustment_cents = -500, owed_cents = base_cents + bonus_cents - 500
              WHERE work_id = 'wrk_drv_quill'`).run();

async function threePlaces() {
  const screen = await dayMoney(db, DAY);
  const review = await dayReview(db, DAY);
  const ledger = await peopleToPay(db);
  return { screen, review, ledger };
}

console.log('\n== the three places give one answer, per driver ==');
{
  const { screen, review, ledger } = await threePlaces();
  const FIELDS = ['paid_minutes', 'hourly_cents', 'base_cents', 'bonus_cents', 'adjustment_cents', 'owed_cents', 'pay_state', 'paid_word'];
  for (const d of DRIVERS) {
    const s = screen.drivers.find((x) => x.driver_id === d.id);
    const r = review.drivers.find((x) => x.driver_id === d.id);
    ok(d.name + ': the money screen and the review both have him', !!s && !!r, { s: !!s, r: !!r });
    if (!s || !r) continue;
    eq(d.name + ': review.pay is the money screen’s line, field for field',
      FIELDS.map((f) => r.pay && r.pay[f]), FIELDS.map((f) => s[f]));
    eq(d.name + ': and the review’s own headline fields say the same',
      [r.paid_minutes, r.hourly_cents, r.hourly_pay_cents, r.review_bonus_cents, r.adjustment_cents, r.owed_cents],
      [s.paid_minutes, s.hourly_cents, s.base_cents, s.bonus_cents, s.adjustment_cents, s.owed_cents]);
    const l = ledger.find((x) => x.driver_id === d.id);
    if (l) {
      eq(d.name + ': the back-office ledger row is the same pay',
        [l.minutes, l.hourly_cents, l.base_cents, l.bonus_cents, l.adjustment_cents, l.owed_cents],
        [s.paid_minutes, s.hourly_cents, s.base_cents, s.bonus_cents, s.adjustment_cents, s.owed_cents]);
    }
    ok(d.name + ': every figure is integer cents or an honest null',
      ['hourly_cents', 'base_cents', 'bonus_cents', 'adjustment_cents', 'owed_cents', 'paid_cents']
        .every((f) => s[f] === null || Number.isInteger(s[f])), s);
  }

  const arlo = screen.drivers.find((x) => x.driver_id === 'drv_arlo');
  const expectA = owedFrom({ minutes: 336, hourlyCents: RATE, bonusCents: 500 });
  eq('Arlo: minutes x the active rate, plus his one review bonus', [arlo.base_cents, arlo.bonus_cents, arlo.bonus_count, arlo.owed_cents],
    [expectA.base_cents, 500, 1, expectA.owed_cents]);
  eq('  his tip is his, beside the pay and never in it', [arlo.tips_kept_cents, arlo.owed_cents - arlo.base_cents - arlo.bonus_cents], [2000, 0]);
  const quill = screen.drivers.find((x) => x.driver_id === 'drv_quill');
  eq('Quill: the approved adjustment is in the total, with its reason',
    [quill.adjustment_cents, quill.adjustment_reason, quill.owed_cents], [-500, 'started late', quill.base_cents - 500]);
  const wren = screen.drivers.find((x) => x.driver_id === 'drv_wren');
  eq('Wren: a closed day with no work row yet reads its own clock, the rule the release will use',
    [wren.paid_minutes, wren.hours.basis, wren.owed_cents], [250, 'DERIVED', owedFrom({ minutes: 250, hourlyCents: RATE }).owed_cents]);
  const birch = screen.drivers.find((x) => x.driver_id === 'drv_birch');
  eq('Birch: a day never closed is unknown, never $0', [birch.paid_minutes, birch.owed_cents, birch.pay_state], [null, null, 'HOURS_NEED_REVIEW']);
  eq('  and nobody is PAID before a payment is recorded', screen.drivers.map((x) => x.paid_word), ['UNPAID', 'UNPAID', 'UNPAID', 'UNPAID']);
  ok('driver pay is its own figure, apart from business money',
    screen.costs.driver_pay_unpaid_cents === arlo.owed_cents + quill.owed_cents + wren.owed_cents, screen.costs);
}

console.log('\n== the pay text Bray copies ==');
{
  const { screen } = await threePlaces();
  const arlo = screen.drivers.find((x) => x.driver_id === 'drv_arlo');
  const t = arlo.pay_text;
  ok('it greets the driver by first name', /^Hi Arlo,/.test(t), t);
  ok('  names the day in words', /Saturday 5\/17/.test(t), t);
  ok('  shows hours, rate and base', t.includes('5h 36m at $' + (RATE / 100).toFixed(2) + '/hr = $' + (arlo.base_cents / 100).toFixed(2)), t);
  ok('  shows the bonus and the total', /Review bonus \(1\): \$5\.00/.test(t) && t.includes('Total: $' + (arlo.owed_cents / 100).toFixed(2)), t);
  ok('  names the tips only to say they are his and not included', /Tips you kept \(\$20\.00\) are yours and are not included/.test(t), t);
  ok('  has no em dash or en dash', !/[—–]/.test(t), t);
  ok('  and is signed by the reader, never a hard-coded name', / Bray$/.test(t) &&
    / Lyle$/.test(payText(arlo, { date: DAY, sender: 'OPERATOR' })), t);
  const quill = screen.drivers.find((x) => x.driver_id === 'drv_quill');
  ok('an adjustment is shown signed, with its reason', /Adjustment: -\$5\.00 \(started late\)/.test(quill.pay_text), quill.pay_text);
  const birch = screen.drivers.find((x) => x.driver_id === 'drv_birch');
  eq('no text when HSF cannot say what he is owed (a guessed total is worse than none)', birch.pay_text, null);
}

console.log('\n== paying is recorded once, and all three places say PAID ==');
{
  const quillComp = raw.prepare(`SELECT id, owed_cents FROM employee_compensation WHERE work_id = 'wrk_drv_quill'`).get();
  const pay = await call(BRAY, { pay: { compensation_id: quillComp.id, method: 'VENMO' } });
  ok('setup: Bray marked Quill paid through the back office', pay.status === 200 && pay.body.paid === true, pay);
  const { screen, review, ledger } = await threePlaces();
  const s = screen.drivers.find((x) => x.driver_id === 'drv_quill');
  const r = review.drivers.find((x) => x.driver_id === 'drv_quill');
  eq('the money screen, the review and the ledger agree he is PAID',
    [s.pay_state, s.paid_word, r.paid_word, ledger.some((l) => l.driver_id === 'drv_quill'),
      (await routePayReadiness(db, 'rte_drv_quill')).state],
    ['PAID', 'PAID', 'PAID', false, 'PAID']);
  eq('  and still owed nothing, at the amount the ledger owed', [s.still_owed_cents, s.paid_cents], [0, quillComp.owed_cents]);
  ok('  the text says paid, by Venmo', /Paid by venmo\./.test(s.pay_text), s.pay_text);
  const again = await call(BRAY, { pay: { compensation_id: quillComp.id, method: 'VENMO' } });
  ok('  paying twice is refused as already paid', again.body.already === true, again.body);
}

console.log('\n== a bonus in last week’s pay packet is not shown again ==');
{
  const DAY2 = '2031-05-24';
  ins(raw, 'routes', { id: 'rte_arlo_2', route_date: DAY2, driver_id: 'drv_arlo', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'employee_work', { id: 'wrk_arlo_2', driver_id: 'drv_arlo', work_date: DAY2, minutes: 200,
    route_id: 'rte_arlo_2', source: 'APP_DERIVED', evidence: 'OBSERVED', status: 'RECORDED',
    data_mode: 'PRODUCTION', entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
  const next = await dayMoney(db, DAY2);
  const a2 = next.drivers.find((x) => x.driver_id === 'drv_arlo');
  eq('next Saturday’s line has no bonus: it was stamped into the first packet', [a2.bonus_cents, a2.owed_cents],
    [0, owedFrom({ minutes: 200, hourlyCents: RATE }).owed_cents]);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
