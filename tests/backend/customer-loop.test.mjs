/* CUSTOMER LOOP 1 — the loop actually closes (CL1, 2026-09-22).
 *
 * The matrix the owner asked for: a check-in that settles, an answer that does something, a
 * problem that becomes a case somebody can finish, a running-late text HSF knows was sent, a
 * review ask that is never gated on how the customer felt, and one card per customer.
 *
 * Everything runs against the real schema in memory — every migration, every trigger. */
import { freshDb, ins } from './_memory-db.mjs';
import { closeDeliveredRecoveries, resolveRecovery, RESOLUTIONS, isStillOwed }
  from '../../functions/_lib/service-recovery-close.mjs';
import { updateAlreadySent, reUpdateReason, updateKey, customerUpdateDraft, RE_UPDATE_AFTER_MIN }
  from '../../functions/_lib/promise-risk.mjs';
import { oneCardPerCustomer, concernOf, CONCERNS } from '../../functions/_lib/customer-concern.mjs';
import { reviewRequestText } from '../../functions/_lib/review-request.mjs';
import { followUpFor, followUpText, OUTCOMES, STEPS } from '../../functions/_lib/customer-follow-up.mjs';
import { recordCommunication } from '../../functions/_lib/comms.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

const DAY = '2031-05-17', TODAY = '2031-05-18';
const TS = '2031-05-17T20:00:00.000Z';

/* One delivered customer, with whatever history a test needs. */
function world({ status = 'COMPLETED', cancelled = false } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'Bowman Hart', phone: '(555) 010-0001', active: 1,
    role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_1', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_1', customer_name: 'Dana Fields', canonical_key: 'ord_1',
    phone: '(555) 020-3000', amount_due_cents: 29500, order_status: cancelled ? 'CANCELED' : status,
    planned_date: DAY, requested_date: DAY, pre_cutover: 0, data_mode: 'PRODUCTION',
    created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_1', route_id: 'rte_1', order_id: 'ord_1', stop_sequence: 0,
    status: cancelled ? 'CANCELED' : 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  return { raw, db };
}
const openRecovery = (raw, { status = 'OPEN', fulfilled = null } = {}) => {
  ins(raw, 'service_recovery', { id: 'rec_1', original_order_id: 'ord_1', original_date: DAY,
    reason: 'Stacking was not finished.', status, pricing_treatment: 'UNRESOLVED',
    fulfilled_order_id: fulfilled, data_mode: 'PRODUCTION', entered_by: 'BRAY',
    created_at: TS, updated_at: TS });
};
/* A make-good order that was actually delivered. */
const deliverMakeGood = (raw) => {
  ins(raw, 'orders', { id: 'ord_mg', customer_name: 'Dana Fields', canonical_key: 'ord_mg',
    amount_due_cents: 0, amount_override_cents: 0, order_status: 'COMPLETED', planned_date: TODAY,
    requested_date: TODAY, pricing_treatment: 'COMPLIMENTARY',
    pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_mg', route_id: 'rte_1', order_id: 'ord_mg', stop_sequence: 1,
    status: 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
};
const order = async (db) => db.prepare(`SELECT * FROM orders WHERE id = 'ord_1'`).first();
const card = (type, extra = {}) => ({ type, ...extra });

console.log('\n== 1-2. the next-day check-in is one concern, and confirming it settles it ==');
{
  const { raw, db } = world();
  const f = await followUpFor(db, await order(db), { today: TODAY, actor: 'OPERATOR' });
  eq('1. a delivered customer is owed a check-in', [f.eligible, f.step], [true, STEPS.FOLLOW_UP]);
  await recordCommunication(db, { orderId: 'ord_1', type: 'FOLLOW_UP_SENT', channel: 'SMS', actorId: 'BRAY' });
  const after = await followUpFor(db, await order(db), { today: TODAY });
  eq('2. once it is sent, nobody is asked to send it again (the next step is the review request)', [after.check_in, after.step], ['SENT', STEPS.REVIEW_REQUEST]);
}

console.log('\n== 3-5. what the answer does ==');
{
  const { raw, db } = world();
  await recordCommunication(db, { orderId: 'ord_1', type: 'FOLLOW_UP_SENT', channel: 'SMS', actorId: 'BRAY' });
  await recordCommunication(db, { orderId: 'ord_1', type: OUTCOMES.ALL_GOOD, channel: 'SMS', actorId: 'BRAY' });
  const recoveries = raw.prepare(`SELECT COUNT(*) AS n FROM service_recovery`).all()[0].n;
  eq('3. "everything was fine" opens no service recovery', recoveries, 0);
  const r = await followUpFor(db, await order(db), { today: TODAY, actor: 'OPERATOR' });
  eq('4. and the review request is available under the ordinary rules', [r.step, r.review_state], [STEPS.REVIEW_REQUEST, 'REQUEST_DUE']);

  /* 5. the same customer, but they never answered. */
  const { db: db2 } = world();
  await recordCommunication(db2, { orderId: 'ord_1', type: 'FOLLOW_UP_SENT', channel: 'SMS', actorId: 'BRAY' });
  await recordCommunication(db2, { orderId: 'ord_1', type: OUTCOMES.NO_REPLY, channel: 'SMS', actorId: 'BRAY' });
  const r2 = await followUpFor(db2, await order(db2), { today: TODAY, actor: 'OPERATOR' });
  /* no-reply-1 (Lyle 2026-10-27): "Did not respond" is its own answer and ends the day-after; no review ask. */
  ok('5. a customer recorded as Did not respond is not asked for a review, and opens nothing',
    r2.step === null && r2.hold === 'NO_REPLY', r2.hold);
}

console.log('\n== 6-8. a reported problem becomes a case that can be finished ==');
{
  const { raw, db } = world();
  openRecovery(raw);
  const f = await followUpFor(db, await order(db), { today: TODAY });
  eq('6-7. while HSF owes them something, the check-in and the review request both wait',
    [f.hold, f.step, f.review_state], ['OPEN_SERVICE_ISSUE', null, 'ISSUE_OPEN']);

  const res = await resolveRecovery(db, { id: 'rec_1', resolution: RESOLUTIONS.RESOLVED_WITH_CUSTOMER,
    note: 'Spoke to them, they are happy.', actor: 'BRAY', now: TS });
  eq('8a. a person can settle it without pretending it never happened', [res.ok, res.status, res.resolution],
    [true, 'FULFILLED', 'RESOLVED_WITH_CUSTOMER']);
  const r = await followUpFor(db, await order(db), { today: TODAY });
  ok('8b. and the review request comes back once it is settled (B), though the check-in comes first', r.step === STEPS.FOLLOW_UP && r.review_state === 'REQUEST_DUE', [r.step, r.review_state]);
  const again = await resolveRecovery(db, { id: 'rec_1', resolution: RESOLUTIONS.NO_ACTION_NEEDED, actor: 'LYLE' });
  eq('   settling it twice does not rewrite the first answer', [again.already, again.resolution],
    [true, 'RESOLVED_WITH_CUSTOMER']);
  const bad = await resolveRecovery(db, { id: 'rec_1', resolution: 'WHATEVER', actor: 'BRAY' });
  eq('   and an invented resolution is refused', bad.code, 'BAD_RESOLUTION');
}

console.log('\n== the production shape: a make-good that was delivered and never closed ==');
{
  const { raw, db } = world();
  deliverMakeGood(raw);
  openRecovery(raw, { status: 'SCHEDULED', fulfilled: 'ord_mg' });
  const before = await followUpFor(db, await order(db), { today: TODAY });
  eq('before: the delivered make-good still blocks that customer', before.hold, 'OPEN_SERVICE_ISSUE');
  const closed = await closeDeliveredRecoveries(db, { now: TS });
  eq('the delivery itself closes the case', [closed.closed, closed.ids], [1, ['rec_1']]);
  const row = raw.prepare(`SELECT status, resolution, resolved_by, fulfilled_at FROM service_recovery`).all()[0];
  eq('  recorded as what it was, by the system, against evidence',
    [row.status, row.resolution, row.resolved_by, !!row.fulfilled_at],
    ['FULFILLED', 'MAKE_GOOD_DELIVERED', 'SYSTEM:MAKE_GOOD_DELIVERED', true]);
  const second = await closeDeliveredRecoveries(db, { now: TS });
  eq('  running it again closes nothing', second.closed, 0);
  const after = await followUpFor(db, await order(db), { today: TODAY });
  ok('  and that customer is reachable again', after.eligible === true, after.hold);
}

console.log('\n== a case with no delivered make-good is never closed by the system ==');
{
  const { raw, db } = world();
  openRecovery(raw, { status: 'SCHEDULED', fulfilled: null });
  const closed = await closeDeliveredRecoveries(db, { now: TS });
  eq('nothing to prove, nothing closed', closed.closed, 0);
  ok('  it is still owed', isStillOwed(raw.prepare(`SELECT * FROM service_recovery`).all()[0]));
}

console.log('\n== 11-16. the running-late text, and when it is owed again ==');
{
  const inside = customerUpdateDraft({ customerName: 'Dana Fields', forecastArrivalMin: 800, minutesOver: 0 });
  eq('11. inside the promised window nobody is texted', [inside.needed, inside.reason], [false, 'INSIDE_PROMISE']);
  const over = customerUpdateDraft({ customerName: 'Dana Fields', forecastArrivalMin: 923, minutesOver: 25, actor: 'OPERATOR' });
  ok('12. well outside it, a draft is prepared with a time rounded to five minutes',
    over.needed && over.estimate_min === 925 && /around 3:25 PM/.test(over.text), over.text);
  ok('   it is signed by whoever is signed in, and never sends itself',
    /this is Lyle with High School Firewood/.test(over.text) && over.sends_itself === false);
  ok('   and carries no em dash', !/—/.test(over.text));

  const told = { level: 'PUSH', estimate_min: 925, at: TS };
  eq('13-14. once they have been told, the same state does not ask again',
    updateAlreadySent(told, { level: 'PUSH', estimateMin: 925 }), true);
  eq('   a four-minute wobble is the same promise to the customer (16)',
    updateAlreadySent(told, { level: 'PUSH', estimateMin: 929 }), true);
  eq('15a. a worse level is worth another text',
    updateAlreadySent(told, { level: 'MISS', estimateMin: 925 }), false);
  ok('   and it says why', /worse/.test(reUpdateReason(told, { level: 'MISS', estimateMin: 925 })));
  eq('15b. so is a materially later time',
    updateAlreadySent(told, { level: 'PUSH', estimateMin: 925 + RE_UPDATE_AFTER_MIN }), false);
  ok('   with the movement named',
    /moved 20 minutes later/.test(reUpdateReason(told, { level: 'PUSH', estimateMin: 945 })),
    reUpdateReason(told, { level: 'PUSH', estimateMin: 945 }));
  eq('   a quieter forecast is never a reason to text',
    updateAlreadySent(told, { level: 'ATTENTION', estimateMin: 905 }), true);
  ok('   the identity is what they were told, not when',
    updateKey({ orderId: 'ord_1', level: 'PUSH', estimateMin: 923 }) ===
    updateKey({ orderId: 'ord_1', level: 'PUSH', estimateMin: 925 }),
    updateKey({ orderId: 'ord_1', level: 'PUSH', estimateMin: 923 }));
}

console.log('\n== 13. saying "I sent it" twice records one message ==');
{
  const { raw, db } = world();
  const key = updateKey({ orderId: 'ord_1', level: 'PUSH', estimateMin: 925 });
  const a = await recordCommunication(db, { orderId: 'ord_1', type: 'CUSTOMER_UPDATE_SENT', idempotencyKey: key });
  const b = await recordCommunication(db, { orderId: 'ord_1', type: 'CUSTOMER_UPDATE_SENT', idempotencyKey: key });
  eq('one row, and the second tap says so', [raw.prepare(`SELECT COUNT(*) AS n FROM communication_events
    WHERE type = 'CUSTOMER_UPDATE_SENT'`).all()[0].n, !!b.already, b.id === a.id], [1, true, true]);
}

console.log('\n== 17-18. route risk never reads what the customer was told ==');
{
  const src = (await import('node:fs')).readFileSync(
    new URL('../../functions/_lib/promise-risk.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('17. the risk module reads no communication history at all',
    !/communication_events|last_?told|lastToldEta|customer_message_snapshots/i.test(src));
  ok('18. what was sent is kept for dedupe and the record, never for lateness',
    /updateAlreadySent/.test(src) && !/slack[^\n]*told/i.test(src));
}

console.log('\n== the two rules a screen can quietly break ==');
{
  const fs = await import('node:fs');
  const ev = fs.readFileSync(new URL('../../functions/_lib/operator-events.mjs', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  /* F. The calls that decide a risk take the promise and the forecast. Nothing about a message
     may reach them, or "how late are we" starts meaning "what did we last say". */
  const calls = (ev.match(/(closeSlack|nextLevel)\([^)]*\)/g) || []);
  ok('the risk is computed from the promise and the forecast alone (F)',
    calls.length >= 2 && calls.every((c) => !/told|sent|communication/i.test(c)), calls);

  /* I. Copying is not sending. The endpoint that records a sent message must refuse to record
     one nobody confirmed. */
  const comms = fs.readFileSync(new URL('../../functions/api/operator/comms.js', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  ok('recording a sent message requires a person to confirm it (I)',
    /if \(!body\.confirm_sent\) return badRequest/.test(comms),
    (comms.match(/confirm_sent[^\n]*/g) || []).slice(0, 2));
  ok('  and nothing in the app marks a message sent on its own',
    !/confirm_sent\s*[:=]\s*true/.test(comms.replace(/body\.confirm_sent/g, '')),
    (comms.match(/confirm_sent[^\n]*/g) || []).slice(0, 3));
}

console.log('\n== 19-21. one customer, one concern ==');
{
  const cards = [
    card('SERVICE_RECOVERY_DUE', { order_id: 'ord_1' }),
    card('PROBLEM_COMPLAINT', { order_id: 'ord_1' }),
    card('REVIEW_REQUEST_AVAILABLE', { order_id: 'ord_1' }),
    card('MONEY_UNPAID', { order_id: 'ord_1' }),
    card('PROMISE_AT_RISK', { order_id: 'ord_2' }),
    card('CUSTOMER_MESSAGE_UPDATE', { order_id: 'ord_2' })
  ];
  const { kept, hidden } = oneCardPerCustomer(cards);
  eq('19. a customer owed a make-good shows that, not their check-in as well',
    kept.filter((c) => c.order_id === 'ord_1').map((c) => c.type), ['SERVICE_RECOVERY_DUE', 'MONEY_UNPAID']);
  eq('20. a customer who needs telling shows one card, not two',
    kept.filter((c) => c.order_id === 'ord_2').map((c) => c.type), ['PROMISE_AT_RISK']);
  eq('21. money is never folded into a customer concern', concernOf(card('MONEY_UNPAID')), null);
  eq('   and what stands behind a card is counted, not lost', hidden.length, 3);
  ok('   the card says there is more behind it',
    kept.find((c) => c.type === 'SERVICE_RECOVERY_DUE').also_about_this_customer === 2);
  eq('   the winning concern is named', kept.find((c) => c.type === 'PROMISE_AT_RISK').customer_concern,
    CONCERNS.CUSTOMER_UPDATE);
}

console.log('\n== 22-25. the quiet rules ==');
{
  const urgent = [{ type: 'PROBLEM_COMPLAINT', order_id: 'ord_1', urgent: true },
    { type: 'SERVICE_RECOVERY_DUE', order_id: 'ord_1' }];
  eq('22. an urgent card is never folded away', oneCardPerCustomer(urgent).kept.length, 2);

  const { db: cdb } = world({ cancelled: true });
  const f = await followUpFor(cdb, await order(cdb), { today: TODAY });
  eq('24. a cancelled order is never followed up', [f.eligible, f.hold], [false, 'NOT_DELIVERED_YET']);

  const { db: udb } = world();
  const t = followUpText({ order: { customer_name: 'Dana Fields' }, actor: 'OPERATOR', deliveredDate: DAY, today: TODAY });
  ok('25. with no confirmed driver the check-in names nobody', !/Bowman/.test(t) && /your delivery\? Is there anything/.test(t), t);
  ok('   and the words the customer reads carry no em dash (owner rule)', !/—/.test(t), t);
  ok('   and it is introduced by the person sending it, with no sign-off to contradict it',
    /this is Lyle with High School Firewood/.test(t) && !/Thanks,/.test(t), t.slice(0, 70));
}

console.log('\n== the shapes production already holds ==');
{
  /* PRODUCTION HAS 13 COMMUNICATION ROWS WITH NO IDEMPOTENCY KEY, written before the column
     existed. NULL never collides in a unique index, so they must be left exactly as they are
     while new rows still dedupe. A fresh test database would never contain one. */
  const { raw, db } = world();
  for (const type of ['ACK_SENT', 'DAY_BEFORE_SENT', 'FOLLOW_UP_SENT']) {
    raw.prepare(`INSERT INTO communication_events
      (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
      VALUES (?, 'ord_1', ?, 'SMS', NULL, 'OPERATOR', 'BRAY', 'SENT', ?, ?)`)
      .run('legacy_' + type, type, TS, TS);
  }
  const key = updateKey({ orderId: 'ord_1', level: 'PUSH', estimateMin: 925 });
  const first = await recordCommunication(db, { orderId: 'ord_1', type: 'CUSTOMER_UPDATE_SENT', idempotencyKey: key });
  const again = await recordCommunication(db, { orderId: 'ord_1', type: 'CUSTOMER_UPDATE_SENT', idempotencyKey: key });
  eq('old rows with no dedupe key are left alone',
    raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE idempotency_key IS NULL`).all()[0].n, 3);
  ok('  and a new message still records once', again.already === true && again.id === first.id, again);
  /* And the legacy FOLLOW_UP_SENT row — keyed on the order, as the canonical queue writes it —
     still settles that customer's check-in. */
  const f = await followUpFor(db, await order(db), { today: TODAY });
  eq('  a check-in sent before this pass still counts as sent', f.check_in, 'SENT');
}

console.log('\n== the review request, and the policy it must never break ==');
{
  const text = reviewRequestText();
  ok('C. it never asks for five stars', !/5 star|five star|5-star|star/i.test(text), text.slice(0, 80));
  ok('D. it never asks them to name a driver', !/driver|Bowman|mention (him|her|them)/i.test(text));
  ok('E. it asks for nothing particular: a quick review (Lyle\'s words, followup-seq-2)', /would you leave us a quick review\?/.test(text) && !/Good or bad|positive|great review/i.test(text), text);
  ok('F. the ordinary Google link is what it offers, once', (text.match(/https:\/\/g\.page\/r\//g) || []).length === 1);
  ok('   and the words the customer reads carry no em dash (owner rule)', !/—/.test(text), text);

  const src = (await import('node:fs')).readFileSync(
    new URL('../../functions/_lib/review-request.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('A. the request reads no follow-up outcome and no star rating anywhere',
    !/ALL_GOOD|FOLLOW_UP_PROBLEM|NO_REPLY|e\.rating|review_events\.rating|stars/i.test(src),
    (src.match(/ALL_GOOD|FOLLOW_UP_PROBLEM|NO_REPLY|e\.rating|stars/gi) || []).slice(0, 3));
}

console.log('\n== an asked customer is not asked again ==');
{
  const { db } = world();
  await recordCommunication(db, { orderId: 'ord_1', type: 'FOLLOW_UP_SENT', channel: 'SMS', actorId: 'BRAY' });
  const before = await followUpFor(db, await order(db), { today: TODAY });
  await recordCommunication(db, { orderId: 'ord_1', type: 'REVIEW_REQUEST_SENT', channel: 'SMS', actorId: 'BRAY' });
  const after = await followUpFor(db, await order(db), { today: TODAY });
  eq('recording the request is what stops it being asked twice', [before.step, after.step, after.review_state],
    [STEPS.REVIEW_REQUEST, null, 'REQUEST_SENT']);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
