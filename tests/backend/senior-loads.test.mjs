/* A SENIOR IS ONE PRICE AND THREE DELIVERIES (senior-loads-1, owner 2026-11-02).
 *
 * Bray: "build in the app that Josh does have two more."
 *
 *   1. SET UP      a Senior gets deliveries 2 and 3 as their own $0 orders, ACKNOWLEDGED, no day, the same customer
 *   2. ONCE        set up twice (a retry, a double tap) and nothing more is created
 *   3. QUIET       no confirmation is owed for them and no NEW_ORDER push is raised
 *   4. RE-LINED    a Senior still carrying its SENIOR line is planned as one Junior-size delivery, the $1,199 kept
 *   5. MONEY       the $1,199 is on delivery 1 once; deliveries 2 and 3 are $0 (no payment due)
 *   6. THE CARD    TODAY says "Mr. Ginsworth: 2 Senior deliveries left" with SCHEDULE NEXT, Lyle's, until all are delivered
 *   7. HAND-SET    a Senior already hand-set as a Junior with the $1,199 override (Josh, 11/2) converts the same way
 *   9. NEW PRICE   price-change-1 (owner 11/9): a Senior priced now is $1,299 and is set up at $1,299; one sold at $1,199
 *                  keeps $1,199 (both are recognised as Seniors); a $345 Junior is not a Senior
 *
 *   node tests/backend/senior-loads.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { ensureSeniorLoads, seniorLoadsFor, liveSeniors, balanceWords, salutationOf, seniorFulfilment,
  SENIOR_LOAD_TREATMENT, SENIOR_PRICE_CENTS, seniorPriceOf } from '../../functions/_lib/senior-loads.mjs';
import { syncOperatorEvents } from '../../functions/_lib/operator-events.mjs';
import { customerAmountFor } from '../../functions/_lib/price-truth.mjs';
import { ownerOf } from '../../functions/_lib/task-ownership.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as seniorPost, onRequestGet as seniorGet } from '../../functions/api/operator/senior-loads.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const today = businessToday();
const SAT = addDays(today, 3);
const NOW = new Date().toISOString();

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_t', rev: 1, packages_json: JSON.stringify({
    FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, better_value_bp: 8500, senior_sections: 3, recheck_tolerance_bp: 1500, active: 1, created_at: NOW });
  return { raw, db };
}
function order(raw, id, extra = {}) {
  ins(raw, 'orders', { id, canonical_key: 'ck_' + id, customer_name: 'Josh Ginsworth', title: 'Mr.', phone: '5550001111',
    address: '14530 Zzfixture Rd, Milton, GA 30004', package: 'SENIOR', service: 'STACKED', amount_due_cents: 119900,
    placement_access: 'Gate Code: 7361', notes: 'Gate Code: 7361', order_status: 'ACKNOWLEDGED', distance_state: 'LOCAL',
    geocode_status: 'OK', geocode_lat: 34.1, geocode_lng: -84.3, payment_preference: 'VENMO',
    requested_date: SAT, created_at: NOW, updated_at: NOW, ...extra });
}
function item(raw, orderId, pkg) {
  ins(raw, 'order_items', { id: 'itm_' + orderId, order_id: orderId, package: pkg, quantity: 1, seq: 1, created_at: NOW, updated_at: NOW });
}
const laterRows = (raw, sid) => raw.prepare(
  `SELECT o.* FROM orders o JOIN raw_order_sources r ON r.canonical_order_id = o.id
    WHERE r.source_type = 'SENIOR_LOAD' AND r.source_key LIKE ? ORDER BY r.source_key`).all('senior-load:' + sid + ':%');

console.log('\n== 1. a website Senior gets deliveries 2 and 3 ==');
{
  const { raw, db } = world();
  order(raw, 'ord_sen'); item(raw, 'ord_sen', 'SENIOR');
  const r = await ensureSeniorLoads(db, 'ord_sen', { actorId: 'OPERATOR', today });
  ok('set up', r.ok && r.created.length === 2, r);
  const laters = laterRows(raw, 'ord_sen');
  eq('  two later deliveries', laters.length, 2);
  ok('  each is $0, a Senior delivery, ACKNOWLEDGED, no day', laters.every((o) => Number(o.amount_due_cents) === 0 &&
    Number(o.amount_override_cents) === 0 && o.pricing_treatment === SENIOR_LOAD_TREATMENT && o.order_status === 'ACKNOWLEDGED' &&
    !o.requested_date && !o.planned_date), laters.map((o) => [o.amount_due_cents, o.pricing_treatment, o.order_status, o.requested_date]));
  ok('  same customer, address, gate and map result', laters.every((o) => o.customer_name === 'Josh Ginsworth' && o.phone === '5550001111' &&
    /Zzfixture/.test(o.address) && o.placement_access === 'Gate Code: 7361' && o.geocode_lat === 34.1 && o.distance_state === 'LOCAL'));
  ok('  each is one Junior-size item', laters.every((o) => raw.prepare(`SELECT package, quantity FROM order_items WHERE order_id = ?`).all(o.id)
    .map((i) => i.package + 'x' + i.quantity).join() === 'JUNIORx1'));
  ok('  the notes say which delivery and that it is paid', /SENIOR delivery 2 of 3/.test(laters[0].notes) && /Paid on delivery 1/.test(laters[0].notes), laters[0].notes);

  const sen = raw.prepare(`SELECT * FROM orders WHERE id = 'ord_sen'`).get();
  const lines = raw.prepare(`SELECT package, quantity FROM order_items WHERE order_id = 'ord_sen'`).all();
  eq('4. delivery 1 is re-lined to one Junior-size delivery', lines.map((i) => i.package + 'x' + i.quantity).join(), 'JUNIORx1');
  ok('  and still carries the $1,199', Number(sen.amount_due_cents) === 119900 && Number(sen.amount_override_cents) === 119900, sen);
  ok('  on its own day', sen.requested_date === SAT);

  console.log('\n== 2. a second set-up creates nothing ==');
  const again = await ensureSeniorLoads(db, 'ord_sen', { actorId: 'BRAY', today });
  ok('  the second call is fine', again.ok && again.already && again.created.length === 0, again);
  eq('  still two later deliveries', laterRows(raw, 'ord_sen').length, 2);
  const refused = await ensureSeniorLoads(db, laters[0].id, { today });
  ok('  setting up a later delivery is refused and names the Senior', !refused.ok && refused.code === 'IS_LATER_LOAD' && refused.senior_order_id === 'ord_sen', refused);

  console.log('\n== 3. no confirmation owed, no new-order push ==');
  const owed = raw.prepare(`SELECT COUNT(*) n FROM orders WHERE order_status = 'NEW'`).get().n;
  eq('  no Senior delivery is waiting for a confirmation', owed, 0);
  /* A real new order beside them proves the alert would fire: it is the only one. */
  order(raw, 'ord_new', { customer_name: 'Zz Newcomer', phone: '5550002222', package: 'JUNIOR', amount_due_cents: 29500,
    order_status: 'NEW', created_at: new Date(Date.now() - 60000).toISOString() }); item(raw, 'ord_new', 'JUNIOR');
  await syncOperatorEvents(db, {}, { now: NOW, throttle: false });
  const pushes = raw.prepare(`SELECT subject_id FROM operator_events WHERE push_category = 'NEW_ORDER'`).all().map((r) => String(r.subject_id));
  eq('  the only NEW_ORDER alert is the real new order', pushes, ['ord_new']);
  raw.prepare(`UPDATE orders SET order_status = 'ACKNOWLEDGED' WHERE id = 'ord_new'`).run();

  console.log('\n== 5. money: $1,199 once ==');
  const amounts = [sen, ...laters].map((o) => customerAmountFor(o).customer_amount_cents);
  eq('  delivery 1 $1,199, deliveries 2 and 3 $0', amounts, [119900, 0, 0]);
  eq('  the whole Senior adds up to $1,199', amounts.reduce((a, b) => a + b, 0), 119900);

  console.log('\n== 6. the balance card ==');
  const f = await seniorLoadsFor(db, 'ord_sen', { today });
  eq('  3 promised, 0 delivered, 3 left', [f.promised_loads, f.delivered_loads, f.remaining_loads], [3, 0, 3]);
  eq('  delivery 1 has a day, 2 and 3 do not', f.loads.map((l) => l.state), ['SCHEDULED', 'NO_DAY', 'NO_DAY']);
  const fromLater = await seniorLoadsFor(db, laters[1].id, { today });
  ok('  a later delivery answers for its Senior', fromLater.senior_order_id === 'ord_sen' && fromLater.this_order_load === 3, fromLater);
  eq('  the salutation', salutationOf({ customer_name: 'Josh Ginsworth', title: 'Mr.' }), 'Mr. Ginsworth');
  const w = balanceWords(f, 'Mr. Ginsworth');
  eq('  the card title', w.title, 'Mr. Ginsworth: 3 Senior deliveries left');
  ok('  the card says delivery 1\'s day and the hold date', w.detail.includes('delivery 1 on ' + SAT) && /held through \d{4}-03-31/.test(w.detail), w.detail);
  eq('  the next to schedule is delivery 2', f.next_unscheduled_order_id, laters[0].id);
  eq('  the card is Lyle\'s', ownerOf({ type: 'SENIOR_LOADS_LEFT' }).owner, 'OPERATOR');

  raw.prepare(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = 'ord_sen'`).run();
  const after1 = await seniorLoadsFor(db, 'ord_sen', { today });
  eq('  after delivery 1: 2 left', after1.remaining_loads, 2);
  eq('  card title after delivery 1', balanceWords(after1, 'Mr. Ginsworth').title, 'Mr. Ginsworth: 2 Senior deliveries left');
  raw.prepare(`UPDATE orders SET order_status = 'COMPLETED', requested_date = ? WHERE id IN (?, ?)`).run(SAT, laters[0].id, laters[1].id);
  const done = await seniorLoadsFor(db, 'ord_sen', { today });
  eq('  all three delivered: none left', done.remaining_loads, 0);
  const live = await liveSeniors(db, { today });
  ok('  a delivered Senior draws no card', live.every((s) => !s.remaining_loads), live.map((s) => s.remaining_loads));
}

console.log('\n== 7. a Senior hand-set as a Junior with the $1,199 (Josh, 11/2) ==');
{
  const { raw, db } = world();
  order(raw, 'ord_josh', { package: 'JUNIOR', amount_override_cents: 119900,
    amount_override_reason: 'SENIOR $1,199 ... delivery 1 of 3' }); item(raw, 'ord_josh', 'JUNIOR');
  const before = await seniorLoadsFor(db, 'ord_josh', { today });
  ok('  before: not yet known as a Senior (no Senior line, no later deliveries)', before.is_senior === false, before);
  const r = await ensureSeniorLoads(db, 'ord_josh', { actorId: 'OPERATOR', today });
  ok('  converts', r.ok && r.created.length === 2, r);
  const f = r.fulfilment;
  eq('  now 3 promised, 3 left, 2 with no day', [f.promised_loads, f.remaining_loads, f.no_day_loads], [3, 3, 2]);
  const lines = raw.prepare(`SELECT package FROM order_items WHERE order_id = 'ord_josh'`).all().map((i) => i.package).join();
  eq('  his Junior line is left alone', lines, 'JUNIOR');
  const live = await liveSeniors(db, { today });
  ok('  TODAY knows him', live.length === 1 && live[0].senior_order_id === 'ord_josh' && live[0].remaining_loads === 3, live);
  const notSenior = await ensureSeniorLoads(db, 'ord_nope', { today });
  ok('  an order that does not exist is refused', !notSenior.ok && notSenior.code === 'NOT_FOUND');
  order(raw, 'ord_jr', { package: 'JUNIOR', amount_due_cents: 29500, customer_name: 'Zz Other' }); item(raw, 'ord_jr', 'JUNIOR');
  const jr = await ensureSeniorLoads(db, 'ord_jr', { today });
  ok('  a plain $295 Junior is not a Senior', !jr.ok && jr.code === 'NOT_A_SENIOR', jr);
}

console.log('\n== 8. TODAY and the Operator call ==');
{
  const { raw, db } = world();
  const env = { HSF_DB: db, DB: db, HSF_OPERATOR_TOKEN: 't', HSF_TEST_CONTROLS: '1' };
  const call = async (fn, method, path, body) => {
    const res = await fn({ request: new Request('https://x' + path, { method, headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: () => {} });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  order(raw, 'ord_web', { customer_name: 'Zz Sample Webb' }); item(raw, 'ord_web', 'SENIOR');
  const t1 = await call(todayGet, 'GET', '/api/operator/today?date=' + today);
  const c1 = ((t1.data && t1.data.needs_you) || []).filter((n) => n.type === 'SENIOR_LOADS_LEFT');
  ok('a Senior not set up yet: one card that offers SET UP DELIVERIES', t1.status === 200 && c1.length === 1 && c1[0].card_action === 'senior-setup' &&
    c1[0].order_id === 'ord_web', { status: t1.status, c1 });
  ok('  its words say the rest is not set up', c1[0] && /not set up yet/.test(c1[0].detail), c1[0] && c1[0].detail);
  const p1 = await call(seniorPost, 'POST', '/api/operator/senior-loads', { order_id: 'ord_web' });
  ok('the Operator call sets it up', p1.status === 200 && p1.data.created.length === 2, p1);
  const p2 = await call(seniorPost, 'POST', '/api/operator/senior-loads', { order_id: 'ord_web' });
  ok('  a second tap creates nothing', p2.status === 200 && p2.data.created.length === 0 && p2.data.already === true, p2);
  const g = await call(seniorGet, 'GET', '/api/operator/senior-loads?order_id=ord_web');
  ok('  GET answers 3 promised, 3 left', g.status === 200 && g.data.promised_loads === 3 && g.data.remaining_loads === 3, g);
  const t2 = await call(todayGet, 'GET', '/api/operator/today?date=' + today);
  const c2 = ((t2.data && t2.data.needs_you) || []).filter((n) => n.type === 'SENIOR_LOADS_LEFT');
  ok('then the card offers SCHEDULE NEXT on delivery 2', c2.length === 1 && c2[0].card_action === 'order-edit' &&
    c2[0].card_action_label === 'SCHEDULE NEXT' && c2[0].order_id === p1.data.created[0].order_id, c2);
  ok('  titled with the customer and what is left', c2[0] && /: 3 Senior deliveries left$/.test(c2[0].title), c2[0] && c2[0].title);
  raw.prepare(`UPDATE orders SET requested_date = ? WHERE id IN (?, ?)`).run(addDays(today, 20), p1.data.created[0].order_id, p1.data.created[1].order_id);
  const t3 = await call(todayGet, 'GET', '/api/operator/today?date=' + today);
  eq('every delivery left has a day: no card', ((t3.data && t3.data.needs_you) || []).filter((n) => n.type === 'SENIOR_LOADS_LEFT').length, 0);
  const bad = await call(seniorPost, 'POST', '/api/operator/senior-loads', {});
  eq('  POST without an order is refused', bad.status, 400);
}

console.log('\n== 9. the new price list (price-change-1, owner 2026-11-09) ==');
{
  eq('a Senior is $1,299 from 11/9', SENIOR_PRICE_CENTS, 129900);
  eq('seniorPriceOf: a $1,199 override keeps $1,199', seniorPriceOf({ amount_override_cents: 119900, amount_due_cents: 29500 }), 119900);
  eq('  a $1,199 priced total keeps $1,199', seniorPriceOf({ amount_override_cents: null, amount_due_cents: 119900 }), 119900);
  eq('  a $1,299 priced total is $1,299', seniorPriceOf({ amount_due_cents: 129900 }), 129900);
  eq('  nothing that is a Senior price: today\'s', seniorPriceOf({ amount_override_cents: 5000, amount_due_cents: 34500 }), 129900);

  const { raw, db } = world();
  order(raw, 'ord_new_sen', { customer_name: 'Zz Sample Newprice', phone: '5550003333', amount_due_cents: 129900 });
  item(raw, 'ord_new_sen', 'SENIOR');
  const r = await ensureSeniorLoads(db, 'ord_new_sen', { actorId: 'OPERATOR', today });
  ok('a Senior sold at $1,299 is set up', r.ok && r.created.length === 2, r);
  const sen = raw.prepare(`SELECT * FROM orders WHERE id = 'ord_new_sen'`).get();
  ok('  delivery 1 carries $1,299', Number(sen.amount_due_cents) === 129900 && Number(sen.amount_override_cents) === 129900, sen);
  ok('  and says $1,299 in its reason', /SENIOR \$1,299/.test(sen.amount_override_reason) && !/1,199/.test(sen.amount_override_reason), sen.amount_override_reason);
  const amounts = [sen, ...laterRows(raw, 'ord_new_sen')].map((o) => customerAmountFor(o).customer_amount_cents);
  eq('  $1,299 once, then $0 and $0', amounts, [129900, 0, 0]);

  order(raw, 'ord_old_sen', { customer_name: 'Zz Sample Oldprice', phone: '5550004444', amount_due_cents: 119900 });
  item(raw, 'ord_old_sen', 'SENIOR');
  const r2 = await ensureSeniorLoads(db, 'ord_old_sen', { actorId: 'OPERATOR', today });
  const old = raw.prepare(`SELECT * FROM orders WHERE id = 'ord_old_sen'`).get();
  ok('a Senior sold at $1,199 before 11/9 is set up at its own $1,199', r2.ok && Number(old.amount_override_cents) === 119900 &&
    /SENIOR \$1,199/.test(old.amount_override_reason), old);

  order(raw, 'ord_hand', { customer_name: 'Zz Sample Handset', phone: '5550005555', package: 'JUNIOR', amount_due_cents: 34500,
    amount_override_cents: 129900, amount_override_reason: 'SENIOR $1,299 delivery 1 of 3' }); item(raw, 'ord_hand', 'JUNIOR');
  const r3 = await ensureSeniorLoads(db, 'ord_hand', { actorId: 'OPERATOR', today });
  ok('a Junior hand-set to $1,299 is recognised as a Senior', r3.ok && r3.created.length === 2, r3);
  order(raw, 'ord_jr345', { customer_name: 'Zz Sample Junior', phone: '5550006666', package: 'JUNIOR', amount_due_cents: 34500 });
  item(raw, 'ord_jr345', 'JUNIOR');
  const r4 = await ensureSeniorLoads(db, 'ord_jr345', { today });
  ok('  a plain $345 Junior is not a Senior', !r4.ok && r4.code === 'NOT_A_SENIOR' && /\$1,299/.test(r4.says), r4);
}

console.log('\n== pure rules ==');
{
  const f = seniorFulfilment({ senior: { id: 's', order_status: 'CANCELED', date: SAT, created_at: NOW }, laters: [], today });
  ok('a cancelled Senior is owed nothing', f.canceled && f.remaining_loads === 0 && f.missing_loads === 0, f);
  const past = seniorFulfilment({ senior: { id: 's', order_status: 'COMPLETED', date: '2025-11-01', created_at: '2025-11-01T12:00:00Z' },
    laters: [{ order_id: 'a', load: 2, order_status: 'ACKNOWLEDGED', date: null }], today: '2026-04-02' });
  ok('after the hold date it says so', past.past_hold && /which has passed/.test(balanceWords(past, 'Mr. Z').detail), balanceWords(past, 'Mr. Z'));
  eq('  and counts the missing third delivery', past.missing_loads, 1);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
