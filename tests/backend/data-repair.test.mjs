/* DATA REPAIR 1 (data-repair-1; books status 2026-10-07c, SYSTEM ISSUE B4, B7, B9, and A1's second half).
 *
 * Four owner repairs that leave the evidence alone, held through the real handlers and the real
 * schema in memory (no dev server):
 *
 *   A  MOVE / RELINK PAST SALE   current -> target customer, totals proven unchanged, messages not moved,
 *                                refused when the target is missing or the same, idempotent, audited
 *   B  TIP CORRECTION            up or down, original kept, the balance an already-paid tip leaves is a
 *                                visible item, paid history untouched, settled by its own record
 *   C  WRONG-DAY REPAIR          an override row that day reads honor; the raw record, its timestamp and
 *                                its original filing are never touched
 *   D  PARTIAL DRIVER PAY        owed / paid so far / still owed; a part-payment never reads paid in
 *                                full; a later payment closes only what is left; each payment is its own
 *                                row with its own key; over-pay and duplicates are refused
 *
 * FAKE DATA ONLY.   node tests/backend/data-repair.test.mjs */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { moneyByDriver } from '../../functions/_lib/money-by-driver.mjs';
import { backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { moneyNeeds } from '../../functions/_lib/money-truth.mjs';
import { factsStatement, barnArrivalOf, shiftEvidence } from '../../functions/_lib/shift-evidence.mjs';
import { dayMoney } from '../../functions/_lib/day-money.mjs';
import { loadEventDaySql } from '../../functions/_lib/day-association.mjs';
import { recordPayment, payTruth } from '../../functions/_lib/comp-payments.mjs';
import * as repairApi from '../../functions/api/operator/data-repair.js';
import * as officeApi from '../../functions/api/operator/back-office.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const TODAY = businessToday();
const DAY_OLD = addDays(TODAY, -21);      // the day a tap was wrongly filed under
const DAY_NEW = addDays(TODAY, -5);       // the day it really happened on
const DAY_THIRD = addDays(TODAY, -12);
const TS = addDays(TODAY, -30) + 'T20:00:00.000Z';
const TOKEN = 'hsfo_datarepair1';         // under 16 chars after hsfo_: the release gate's secret-scan refuses anything shaped like a real token
let seq = 0;

async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
  ins(raw, 'operator_devices', { id: 'opd_bray', identity: 'BRAY', device_token_hash: await sha256Hex(TOKEN), active: 1, created_at: TS });
  for (const [id, name] of [['drv_a', 'Ana Driver'], ['drv_w', 'Warrick Driver']]) {
    ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-01' + (10 + seq++), active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  }
  const call = async (fn, path, body) => {
    const res = await fn({ request: new Request('https://x' + path, body
      ? { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { headers: { Authorization: 'Bearer ' + TOKEN } }), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
    const j = await res.json();
    return { status: res.status, body: j, data: j.data || j, error: j.error || null };
  };
  const repair = (body) => call(repairApi.onRequestPost, '/api/operator/data-repair', body);
  const preview = (q) => call(repairApi.onRequestGet, '/api/operator/data-repair?' + new URLSearchParams(q).toString());
  return { raw, db, call, repair, preview };
}
const order = (raw, id, name, extra = {}) => ins(raw, 'orders', { id, customer_name: name, canonical_key: id, amount_due_cents: 29500,
  order_status: 'COMPLETED', archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS, ...extra });
const dump = (raw, sql, ...a) => JSON.stringify(raw.prepare(sql).all(...a));
const sums = (raw) => raw.prepare(`SELECT COUNT(*) AS n, SUM(amount_cents) AS a, SUM(received_cents) AS r, SUM(COALESCE(tip_cents,0)) AS t
  FROM revenue_entries WHERE data_mode = 'PRODUCTION' AND status <> 'VOID'`).get();

/* ====================================================================================== A. MOVE */
console.log('\n== A. MOVE / RELINK A PAST SALE ==');
{
  const { raw, db, repair, preview } = await world();
  order(raw, 'ord_lowell_aaa5a8f37', 'ZZ Lowell Customer');
  order(raw, 'ord_other_bbb111111', 'ZZ Other Customer');
  order(raw, 'ord_fresh_ccc222222', 'ZZ Fresh Customer', { order_status: 'ACCEPTED' });
  order(raw, 'ord_sole_ddd333333', 'ZZ Sole Customer');
  order(raw, 'ord_race_eee444444', 'ZZ Race Target', { order_status: 'ACCEPTED' });
  ins(raw, 'revenue_entries', { id: 'rev_own_lowell', occurred_date: DAY_OLD, amount_cents: 10900, received_cents: 10900, status: 'RECEIVED',
    source_type: 'PAST_DELIVERY', source_key: 'HSF-ORDER-ord_lowell_aaa5a8f37', order_id: 'ord_lowell_aaa5a8f37', customer_name: 'ZZ Lowell Customer',
    charge_kind: 'CHARGED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_own_other', occurred_date: DAY_OLD, amount_cents: 29500, received_cents: 29500, status: 'RECEIVED',
    source_type: 'APP_DELIVERY', source_key: 'HSF-ORDER-ord_other_bbb111111', order_id: 'ord_other_bbb111111', customer_name: 'ZZ Other Customer',
    charge_kind: 'CHARGED', tip_cents: 500, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  const sale = (id, extra = {}) => ins(raw, 'revenue_entries', { id, occurred_date: DAY_OLD, amount_cents: 10900, received_cents: 10900, status: 'RECEIVED',
    payment_method: 'VENMO', source_type: 'PAST_SALE', order_id: null, customer_name: 'ZZ Driver Family', description: '1x Sophomore',
    charge_kind: 'CHARGED', due_raw_cents: 10900, paid_raw_cents: 10900, tip_cents: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS, ...extra });
  /* The 10/4 mis-tap: a stand-alone family sale linked to a delivery that has its own money line. */
  sale('rev_ps_wrong', { covers_order_ids_json: JSON.stringify(['ord_lowell_aaa5a8f37']) });
  ins(raw, 'communication_events', { id: 'com_1', order_id: 'ord_lowell_aaa5a8f37', type: 'ACK_SENT', body_text: 'hello', actor_type: 'OPERATOR', status: 'SENT', occurred_at: TS, created_at: TS });
  const before = sums(raw);
  const saleBefore = dump(raw, `SELECT id, occurred_date, amount_cents, received_cents, status, payment_method, source_type, description, due_raw_cents, paid_raw_cents, created_at FROM revenue_entries WHERE id = 'rev_ps_wrong'`);

  let r = await preview({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong' });
  ok('1. a preview with only the sale shows who it is on now and asks for the target, writing nothing', r.status === 200 && r.body.can_commit === false &&
    r.body.missing.includes('target') && /Lowell Customer/.test(JSON.stringify(r.body.now)) && r.body.context.candidates.length >= 3, r.body);
  eq('   (nothing written by looking)', dump(raw, `SELECT * FROM economic_corrections`), '[]');

  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, reason: 'The 10/4 link was a mis-tap: a stand-alone family sale' });
  ok('2. the unlink preview names current and target customer, and proves totals unchanged', r.status === 200 && r.body.can_commit === true &&
    /Lowell Customer/.test(JSON.stringify(r.body.now)) && /stand-alone/.test(JSON.stringify(r.body.will_be)) &&
    r.body.totals.unchanged === true && r.body.totals.before.received_cents === before.r && /Money totals do not change/.test(r.body.consequence.join(' ')) &&
    /Message history stays/.test(r.body.consequence.join(' ')), r.body);
  ok('   the delivery it stops covering keeps its own money line, and the preview says so (no re-book warning)', /keeps its own money line/.test(r.body.consequence.join(' ')) &&
    r.body.needs_ack.length === 0, r.body.needs_ack);

  ok('   and it shows where the messages are (1 on the order it leaves), so "not moved" can be seen', /1 on order 5a8f37/.test(r.body.consequence.join(' ')), r.body.consequence);

  r = await preview({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: 'true', reason: 'The 10/4 link was a mis-tap', confirm: 'true', write_key: 'move-key-9999' });
  ok('   a GET is a preview too: the same answer, and a confirm in the query string writes nothing', r.status === 200 && r.body.can_commit === true && r.body.step === 'PREVIEW' &&
    dump(raw, `SELECT * FROM economic_corrections`) === '[]' && !raw.prepare(`SELECT 1 FROM write_keys WHERE write_key = 'repair:move-key-9999'`).get(), r.body);

  /* REFUSALS */
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_order_id: 'ord_does_not_exist', reason: 'testing a missing target' });
  ok('3. a target that does not exist is refused', r.body.can_commit === false && r.body.refusal.code === 'NO_SUCH_TARGET', r.body);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_order_id: 'ord_lowell_aaa5a8f37', reason: 'testing the same target' });
  ok('4. the same customer as now is refused (SAME_TARGET)', r.body.can_commit === false && r.body.refusal.code === 'SAME_TARGET', r.body);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_own_lowell', target_none: true, reason: 'not a past sale at all' });
  ok('5. only a past sale can be moved: a delivery’s money line is refused', r.body.refusal.code === 'NOT_A_PAST_SALE', r.body);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, move_messages: true, reason: 'also move the messages' });
  ok('6. asking to move message history is refused: a sale has none, messages stay with their orders', r.body.refusal.code === 'MESSAGES_NOT_MOVABLE', r.body);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_no_such', target_none: true, reason: 'no such sale' });
  ok('7. a missing sale is refused', r.body.refusal.code === 'NO_SUCH_ENTRY', r.body);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, confirm: true, reason: 'x' });
  ok('8. a commit without a write_key is refused, and so is one without a reason', r.status === 400 && r.error.code === 'WRITE_KEY_REQUIRED', r.body);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, confirm: true, write_key: 'move-key-0001' });
  ok('   (no reason: REASON_REQUIRED, nothing written)', r.status === 400 && r.error.code === 'REASON_REQUIRED' && sums(raw).n === before.n, r.body);
  eq('   (still linked)', raw.prepare(`SELECT covers_order_ids_json FROM revenue_entries WHERE id = 'rev_ps_wrong'`).get().covers_order_ids_json, JSON.stringify(['ord_lowell_aaa5a8f37']));

  /* THE UNLINK */
  const preview1 = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, reason: 'The 10/4 link was a mis-tap: a stand-alone family sale' });
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, confirm: true, write_key: 'move-key-0001',
    preview_fingerprint: preview1.body.fingerprint, reason: 'The 10/4 link was a mis-tap: a stand-alone family sale' });
  ok('9. the confirmed unlink is applied and the before/after sum check is in the answer', r.status === 200 && r.body.committed === true &&
    r.body.totals.unchanged === true && r.body.totals.before.charged_cents === r.body.totals.after.charged_cents &&
    r.body.totals.before.received_cents === r.body.totals.after.received_cents && r.body.messages_moved === 0, r.body);
  const after = sums(raw);
  eq('   and the ledger sums really are the same', [after.n, after.a, after.r, after.t], [before.n, before.a, before.r, before.t]);
  eq('   the sale itself (id, date, amount, received, method, items, created) is untouched', dump(raw, `SELECT id, occurred_date, amount_cents, received_cents, status, payment_method, source_type, description, due_raw_cents, paid_raw_cents, created_at FROM revenue_entries WHERE id = 'rev_ps_wrong'`), saleBefore);
  eq('   it is now a stand-alone sale', raw.prepare(`SELECT covers_order_ids_json AS c, order_id FROM revenue_entries WHERE id = 'rev_ps_wrong'`).get(), { c: null, order_id: null });
  const corr = raw.prepare(`SELECT field, old_value, new_value, actor, source, reason FROM economic_corrections WHERE revenue_entry_id = 'rev_ps_wrong' ORDER BY rowid`).all();
  ok('10. the old link is kept as history: who, source, reason, old and new value', corr.length === 1 && corr[0].field === 'covers_order_ids_json' &&
    corr[0].old_value === JSON.stringify(['ord_lowell_aaa5a8f37']) && corr[0].new_value === null && corr[0].actor === 'BRAY' &&
    corr[0].source === 'OWNER_UNLINK' && /mis-tap/.test(corr[0].reason), corr);
  const aud = raw.prepare(`SELECT * FROM audit_log WHERE action = 'PAST_SALE_MOVED'`).all();
  const aj = aud.length ? JSON.parse(aud[0].after_json) : {};
  ok('11. an audit row says who, when, why, before and after', aud.length === 1 && aud[0].actor_id === 'BRAY' && aud[0].entity_id === 'rev_ps_wrong' &&
    !!aud[0].created_at && JSON.parse(aud[0].before_json).covers_order_ids.length === 1 && aj.covers_order_ids.length === 0 && /mis-tap/.test(aj.reason) && aj.write_key === 'move-key-0001', aud);
  eq('12. message history was not reassigned', dump(raw, `SELECT id, order_id FROM communication_events`), JSON.stringify([{ id: 'com_1', order_id: 'ord_lowell_aaa5a8f37' }]));

  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, confirm: true, write_key: 'move-key-0001', reason: 'The 10/4 link was a mis-tap: a stand-alone family sale' });
  ok('13. the same key again is the same repair: replayed, nothing written twice', r.status === 200 && r.body.replayed === true && r.body.committed === false &&
    raw.prepare(`SELECT COUNT(*) AS n FROM economic_corrections WHERE revenue_entry_id = 'rev_ps_wrong'`).get().n === 1 &&
    raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'PAST_SALE_MOVED'`).get().n === 1, r.body);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_none: true, reason: 'again, with a new key', confirm: true, write_key: 'move-key-0002' });
  ok('14. a second attempt with a new key finds nothing to move (already stand-alone)', r.status === 409 && r.error.code === 'SAME_TARGET', r.body);
  r = await repair({ kind: 'TIP', route_stop_id: 'x', confirm: true, write_key: 'move-key-0001', reason: 'reusing a key' });
  ok('15. a write_key spent on one kind of repair cannot be reused for another', r.status === 409 && r.error.code === 'KEY_USED_ELSEWHERE', r.body);
  const needs = await moneyNeeds(db, { today: TODAY });
  ok('16. the money questions still read after an unlink (the owner’s answer is not asked again)', typeof needs.counts === 'object', needs.counts);

  /* RELINK to an order that already has its own line needs an explicit acknowledgement */
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_order_id: 'ord_other_bbb111111', reason: 'testing a relink onto an order with a line' });
  ok('17. relinking onto an order that already has its own money line is warned about and needs an ack', r.body.needs_ack.some((a) => a.code === 'TARGET_HAS_OWN_LINE'), r.body.needs_ack);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_order_id: 'ord_other_bbb111111', reason: 'testing a relink onto an order with a line', confirm: true, write_key: 'move-key-0003' });
  ok('   and is refused (ACK_REQUIRED) without it', r.status === 409 && r.error.code === 'ACK_REQUIRED' && raw.prepare(`SELECT covers_order_ids_json AS c FROM revenue_entries WHERE id = 'rev_ps_wrong'`).get().c === null, r.body);

  /* RELINK to an order that has none: a plain move, totals unchanged, the new customer's name carried */
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_wrong', target_order_id: 'ord_fresh_ccc222222', reason: 'It was for the fresh customer', confirm: true, write_key: 'move-key-0004' });
  ok('18. a relink to another customer moves the link and the name, totals unchanged', r.status === 200 && r.body.totals.unchanged === true &&
    r.body.to.linked_order_ids[0] === 'ord_fresh_ccc222222' && raw.prepare(`SELECT customer_name AS n, covers_order_ids_json AS c FROM revenue_entries WHERE id = 'rev_ps_wrong'`).get().n === 'ZZ Fresh Customer', r.body);
  const hist = raw.prepare(`SELECT field, old_value, new_value, source FROM economic_corrections WHERE revenue_entry_id = 'rev_ps_wrong' ORDER BY rowid`).all();
  ok('   and every earlier link and name is still in the history (3 corrections, none deleted)', hist.length === 3 && hist[1].new_value === JSON.stringify(['ord_fresh_ccc222222']) &&
    hist[2].field === 'customer_name' && hist[2].old_value === 'ZZ Driver Family' && hist[1].source === 'OWNER_RELINK', hist);
  eq('   message history still not reassigned', dump(raw, `SELECT id, order_id FROM communication_events`), JSON.stringify([{ id: 'com_1', order_id: 'ord_lowell_aaa5a8f37' }]));
  try { raw.exec(`DELETE FROM economic_corrections WHERE revenue_entry_id = 'rev_ps_wrong'`); } catch { /* may be allowed historically */ }

  /* UNLINKING A SALE THAT IS ITS ORDER'S ONLY MONEY LINE WARNS THAT THE ORDER WOULD BE CHARGED AGAIN */
  sale('rev_ps_sole', { customer_name: 'ZZ Sole Customer', amount_cents: 29500, received_cents: 29500, covers_order_ids_json: JSON.stringify(['ord_sole_ddd333333']) });
  ins(raw, 'past_deliveries', { id: 'pd_sole', order_id: 'ord_sole_ddd333333', delivered_on: DAY_OLD, payment_state: 'PAID', amount_cents: 29500, reason: 'test', recorded_by: 'BRAY', recorded_at: TS });
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_sole', target_none: true, reason: 'testing the re-book warning' });
  ok('19. unlinking the only money line of a delivered order says the next reconcile would charge it again, and needs an ack',
    r.body.needs_ack.some((a) => /REBOOK/.test(a.code) && /counted twice/.test(a.text)), r.body.needs_ack);
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_sole', target_none: true, reason: 'testing the re-book warning', confirm: true, write_key: 'move-key-0005' });
  ok('   without the ack nothing is moved', r.status === 409 && r.error.code === 'ACK_REQUIRED', r.body);

  /* A CHANGED RECORD SINCE THE PREVIEW IS NOT OVERWRITTEN */
  sale('rev_ps_race', { customer_name: 'ZZ Race Customer' });
  const p2 = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_race', target_order_id: 'ord_race_eee444444', reason: 'testing a stale preview' });
  raw.prepare(`UPDATE revenue_entries SET note = 'edited elsewhere', updated_at = ? WHERE id = 'rev_ps_race'`).run('2099-01-01T00:00:00.000Z');
  r = await repair({ kind: 'MOVE_PAST_SALE', entry_id: 'rev_ps_race', target_order_id: 'ord_race_eee444444', reason: 'testing a stale preview', confirm: true, write_key: 'move-key-0006', preview_fingerprint: p2.body.fingerprint });
  ok('20. a sale that changed after the preview is not moved on the old preview (CHANGED_SINCE_PREVIEW)', r.status === 409 && r.error.code === 'CHANGED_SINCE_PREVIEW', r.body);
  ok('   and the key was not spent', !raw.prepare(`SELECT 1 FROM write_keys WHERE write_key = 'repair:move-key-0006'`).get(), null);
}

/* ===================================================================================== B. TIPS */
console.log('\n== B. TIP CORRECTION ==');
{
  const { raw, db, call, repair, preview } = await world();
  order(raw, 'ord_tip_1', 'ZZ Tip Customer');
  ins(raw, 'routes', { id: 'rte_tip', route_date: DAY_OLD, driver_id: 'drv_a', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_tip', route_id: 'rte_tip', order_id: 'ord_tip_1', stop_sequence: 0, status: 'COMPLETE', finalized_amount_cents: 29500, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'payment_status', { route_stop_id: 'stp_tip', method: 'CASH', verified_amount_cents: 29500, tip_cents: 30500, reconciliation_status: 'RECONCILED', custody_state: 'RECEIVED', updated_at: TS });
  ins(raw, 'revenue_entries', { id: 'rev_tip', occurred_date: DAY_OLD, amount_cents: 29500, received_cents: 29500, status: 'RECEIVED', source_type: 'APP_DELIVERY', source_ref: 'stop:stp_tip',
    source_key: 'HSF-ORDER-ord_tip_1', order_id: 'ord_tip_1', route_stop_id: 'stp_tip', customer_name: 'ZZ Tip Customer', charge_kind: 'CHARGED', paid_raw_cents: 29500, tip_cents: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  /* paid history: the driver's pay for the day, already paid. A tip correction must never touch it. */
  ins(raw, 'employee_work', { id: 'wrk_tip', driver_id: 'drv_a', work_date: DAY_OLD, minutes: 450, source: 'MANUAL_CONFIRMED', evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  ins(raw, 'employee_compensation', { id: 'cmp_tip', driver_id: 'drv_a', work_id: 'wrk_tip', work_date: DAY_OLD, minutes: 450, hourly_cents: 1600, base_cents: 12000, owed_cents: 12000, paid_cents: 12000, paid_at: DAY_OLD, paid_method: 'VENMO', payment_status: 'PAID',
    source: 'SYSTEM_DERIVED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  const paidHistory = () => dump(raw, `SELECT * FROM employee_compensation`);
  const ledger = () => dump(raw, `SELECT * FROM revenue_entries`);
  const payRow = () => dump(raw, `SELECT * FROM payment_status`);
  const histBefore = paidHistory(), ledgerBefore = ledger(), payBefore = payRow();

  const cardsBefore = await backOfficeNeeds(db, {});
  ok('0. before: the $305 tip on a $295 delivery is a TIP_LOOKS_WRONG card with no way to lower it', cardsBefore.some((c) => c.type === 'TIP_LOOKS_WRONG' && c.amount_cents === 30500), cardsBefore.map((c) => c.type));
  const mbd0 = await moneyByDriver(db, DAY_OLD);
  eq('   and the driver is held to $305.00 in tips', mbd0.drivers[0].tips_cents, 30500);

  let r = await preview({ kind: 'TIP', route_stop_id: 'stp_tip' });
  ok('1. a preview of just the delivery shows the tip now and asks for the new tip and what the driver has', r.body.can_commit === false &&
    r.body.missing.includes('new_tip') && r.body.missing.includes('driver_received') && /\$305\.00/.test(JSON.stringify(r.body.now)), r.body);
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '10', driver_received: 'ALL', reason: 'He typed the whole payment into the tip box' });
  const t = r.body.tip || {};
  ok('2. lowering $305 to $10 with all $305 already in the driver’s hands: preview shows the driver owes $295.00 back, HSF figures unchanged', r.body.can_commit === true &&
    t.old_cents === 30500 && t.new_cents === 1000 && t.balance_cents === 29500 && t.hsf_figures_changed === false &&
    /Ana owes HSF \$295\.00 back/.test(r.body.consequence.join(' ')) && /left exactly as it is/.test(r.body.consequence.join(' ')) &&
    /\$305\.00 to \$10\.00/.test(r.body.consequence.join(' ')), r.body);
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '305', driver_received: 'ALL', reason: 'no change' });
  ok('3. the same tip is refused', r.body.refusal.code === 'SAME_TIP', r.body);
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '-5', reason: 'negative' });
  ok('4. a negative tip is refused', r.body.refusal.code === 'BAD_TIP', r.body);
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '10', driver_received: '999', reason: 'too much received' });
  ok('5. a driver_received above the tip is refused', r.body.refusal.code === 'BAD_RECEIVED', r.body);
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_nope', new_tip: '10', driver_received: 'NONE', reason: 'no such stop' });
  ok('6. a delivery that does not exist is refused', r.body.refusal.code === 'NO_SUCH_DELIVERY', r.body);
  order(raw, 'ord_tip_2', 'ZZ Tip Customer Two', { order_status: 'ACCEPTED' });
  ins(raw, 'route_stops', { id: 'stp_open', route_id: 'rte_tip', order_id: 'ord_tip_2', stop_sequence: 1, status: 'PENDING', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_open', new_tip: '10', driver_received: 'NONE', reason: 'not delivered' });
  ok('7. a tip on a delivery that was not made is refused', r.body.refusal.code === 'NOT_DELIVERED', r.body);
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '10', driver_received: 'ALL', confirm: true, reason: 'He typed the whole payment into the tip box' });
  ok('8. a commit with no write_key is refused', r.status === 400 && r.error.code === 'WRITE_KEY_REQUIRED', r.body);

  const p = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '10', driver_received: 'ALL', reason: 'He typed the whole payment into the tip box' });
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '10', driver_received: 'ALL', reason: 'He typed the whole payment into the tip box', confirm: true, write_key: 'tip-key-00001', preview_fingerprint: p.body.fingerprint });
  ok('9. the confirmed correction is applied', r.status === 200 && r.body.committed === true && r.body.balance_open === true && r.body.tip.balance_cents === 29500, r.body);
  const row = raw.prepare(`SELECT * FROM tip_corrections WHERE route_stop_id = 'stp_tip' AND kind = 'CORRECTION'`).all();
  ok('10. the correction is its own row: original tip, corrected tip, what the driver has, balance, reason, who, when', row.length === 1 && row[0].old_tip_cents === 30500 &&
    row[0].new_tip_cents === 1000 && row[0].raw_tip_cents === 30500 && row[0].driver_received_cents === 30500 && row[0].balance_cents === 29500 &&
    row[0].actor === 'BRAY' && /whole payment/.test(row[0].reason) && !!row[0].created_at && row[0].write_key === 'tip-key-00001', row);
  eq('11. the driver’s own report is untouched', payRow(), payBefore);
  eq('    HSF’s ledger is untouched', ledger(), ledgerBefore);
  eq('    and paid history is untouched', paidHistory(), histBefore);
  const mbd1 = await moneyByDriver(db, DAY_OLD);
  eq('12. the money screen now holds the driver to $10.00 in tips', mbd1.drivers[0].tips_cents, 1000);
  const cards1 = await backOfficeNeeds(db, {});
  ok('13. TIP_LOOKS_WRONG is gone', !cards1.some((c) => c.type === 'TIP_LOOKS_WRONG'), cards1.map((c) => c.type));
  const bal = cards1.find((c) => c.type === 'TIP_BALANCE_OPEN');
  ok('14. the balance is a visible item: Ana owes HSF $295.00 back', !!bal && /ANA OWES HSF \$295\.00 BACK/.test(bal.title) && bal.balance_cents === 29500 && bal.record_ids[0] === 'stp_tip', bal);
  const aud = raw.prepare(`SELECT * FROM audit_log WHERE action = 'TIP_CORRECTED'`).all();
  ok('15. an audit row says who, when, why, before and after', aud.length === 1 && aud[0].actor_id === 'BRAY' && JSON.parse(aud[0].before_json).tip_cents === 30500 &&
    JSON.parse(aud[0].after_json).tip_cents === 1000 && /whole payment/.test(JSON.parse(aud[0].after_json).reason), aud);
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '10', driver_received: 'ALL', reason: 'He typed the whole payment into the tip box', confirm: true, write_key: 'tip-key-00001' });
  ok('16. the same key again is the same correction (replayed, one row)', r.body.replayed === true && raw.prepare(`SELECT COUNT(*) AS n FROM tip_corrections`).get().n === 1, r.body);

  /* UP, AFTER A DOWN: the newest statement replaces the earlier balance */
  r = await repair({ kind: 'TIP', route_stop_id: 'stp_tip', new_tip: '20', driver_received: '10', reason: 'He did get a $20 tip after all', confirm: true, write_key: 'tip-key-00002' });
  ok('17. a tip can be corrected up as well: $10.00 to $20.00 with $10.00 already paid means HSF owes the driver $10.00', r.status === 200 && r.body.tip.balance_cents === -1000 &&
    r.body.tip.old_cents === 1000 && r.body.tip.raw_cents === 30500, r.body);
  const cards2 = await backOfficeNeeds(db, {});
  const bal2 = cards2.filter((c) => c.type === 'TIP_BALANCE_OPEN');
  ok('    exactly one open balance, now HSF owes Ana $10.00', bal2.length === 1 && /HSF OWES ANA \$10\.00 ON A TIP/.test(bal2[0].title), bal2);
  eq('    the driver is now held to $20.00', (await moneyByDriver(db, DAY_OLD)).drivers[0].tips_cents, 2000);
  eq('    the first correction is still there (nothing updated, nothing deleted)', raw.prepare(`SELECT COUNT(*) AS n FROM tip_corrections WHERE kind = 'CORRECTION'`).get().n, 2);
  let threw = false;
  try { raw.exec(`UPDATE tip_corrections SET new_tip_cents = 0`); } catch { threw = true; }
  ok('    and the table refuses an UPDATE', threw, null);
  threw = false;
  try { raw.exec(`DELETE FROM tip_corrections`); } catch { threw = true; }
  ok('    and a DELETE', threw, null);

  /* SETTLING */
  const open = bal2[0];
  r = await repair({ kind: 'TIP_SETTLE', correction_id: open.correction_id, reason: 'Paid Ana $10.00 by Venmo' });
  ok('18. settling previews what it records and that nothing is paid by it', r.body.can_commit === true && /Nothing is paid or collected/.test(r.body.consequence.join(' ')), r.body);
  r = await repair({ kind: 'TIP_SETTLE', correction_id: open.correction_id, reason: 'Paid Ana $10.00 by Venmo', confirm: true, write_key: 'tip-key-00003' });
  ok('19. the settlement is its own row and the item leaves the list', r.status === 200 && r.body.settled === true &&
    !(await backOfficeNeeds(db, {})).some((c) => c.type === 'TIP_BALANCE_OPEN'), r.body);
  r = await repair({ kind: 'TIP_SETTLE', correction_id: open.correction_id, reason: 'Paid again', confirm: true, write_key: 'tip-key-00004' });
  ok('20. settling twice is refused (ALREADY_SETTLED)', r.status === 409 && r.error.code === 'ALREADY_SETTLED', r.body);
  const first = raw.prepare(`SELECT id FROM tip_corrections WHERE kind = 'CORRECTION' ORDER BY rowid LIMIT 1`).get().id;
  r = await repair({ kind: 'TIP_SETTLE', correction_id: first, reason: 'an old one', confirm: true, write_key: 'tip-key-00005' });
  ok('21. a balance that a later correction replaced cannot be settled (SUPERSEDED)', r.status === 409 && r.error.code === 'SUPERSEDED', r.body);
  eq('22. through all of it, the driver’s report, the ledger and paid history are byte-for-byte what they were', [payRow(), ledger(), paidHistory()], [payBefore, ledgerBefore, histBefore]);
}

/* ============================================================================ C. WRONG-DAY REPAIR */
console.log('\n== C. WRONG-DAY REPAIR ==');
{
  const { raw, db, repair, preview } = await world();
  const at = (d, hhmm) => d + 'T' + hhmm + ':00.000Z';
  ins(raw, 'routes', { id: 'rte_old', route_date: DAY_OLD, driver_id: 'drv_w', status: 'APPROVED', data_mode: 'PRODUCTION', load_count: 1, created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_new', route_date: DAY_NEW, driver_id: 'drv_w', status: 'APPROVED', data_mode: 'PRODUCTION', load_count: 1, created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_third', route_date: DAY_THIRD, driver_id: 'drv_w', status: 'APPROVED', data_mode: 'PRODUCTION', load_count: 1, created_at: TS, updated_at: TS });
  /* the day it really happened on: left the barn 9:17 ET, finished 2:49 PM ET */
  ins(raw, 'route_departures', { id: 'dep_new', route_id: 'rte_new', driver_id: 'drv_w', delivery_date: DAY_NEW, departed_at: at(DAY_NEW, '13:17'), created_at: at(DAY_NEW, '13:17'), updated_at: at(DAY_NEW, '13:17') });
  ins(raw, 'route_day_close', { route_id: 'rte_new', driver_id: 'drv_w', delivery_date: DAY_NEW, return_kind: 'BARN', closed_at: at(DAY_NEW, '18:49'), received_at: at(DAY_NEW, '18:49'), closed_by: 'drv_w', recorded_late: 0, created_at: at(DAY_NEW, '18:49') });
  ins(raw, 'route_departures', { id: 'dep_old', route_id: 'rte_old', driver_id: 'drv_w', delivery_date: DAY_OLD, departed_at: at(DAY_OLD, '13:00'), created_at: at(DAY_OLD, '13:00'), updated_at: at(DAY_OLD, '13:00') });
  /* THE WRONG-DAY TAP: tapped 7:46 ET on DAY_NEW, filed by the phone under the OLD route (the B9 incident) */
  const TAP = at(DAY_NEW, '11:46');
  ins(raw, 'route_load_events', { id: 'rle_tap', route_id: 'rte_old', driver_id: 'drv_w', delivery_date: DAY_OLD, load_index: 1, event: 'LOAD_STARTED', note: null, created_at: at(DAY_NEW, '11:47'), client_created_at: TAP });
  ins(raw, 'route_load_events', { id: 'rle_own', route_id: 'rte_old', driver_id: 'drv_w', delivery_date: DAY_OLD, load_index: 1, event: 'LOAD_STARTED', note: null, created_at: at(DAY_OLD, '12:30'), client_created_at: at(DAY_OLD, '12:30') });
  const rawEvent = () => dump(raw, `SELECT * FROM route_load_events ORDER BY id`);
  const rawBefore = rawEvent();
  const arrivalOf = async (rid) => { const f = await factsStatement(db, 'r.id = ?', [rid]).first(); return { f, arrival: barnArrivalOf(f) }; };

  const a0 = await arrivalOf('rte_new');
  ok('0. before: the new day has no barn arrival (the tap is filed on the old route)', a0.arrival === null && a0.f.load_arrival_at === null, a0);
  const dayCount = async (d) => (await db.prepare(`SELECT COUNT(*) AS n FROM route_load_events le WHERE ${loadEventDaySql('le')} = ?`).bind(d).first()).n;
  eq('   and a day read by delivery date finds nothing under the new day', await dayCount(DAY_NEW), 0);

  let r = await preview({ kind: 'WRONG_DAY', driver_id: 'drv_w', date: DAY_NEW });
  const cand = (r.body.context && r.body.context.candidates) || [];
  ok('1. the driver’s pay line can list records that happened on a day but are filed under another', r.body.missing.includes('entity_id') && cand.some((c) => c.id === 'rle_tap' && c.happened_on === DAY_NEW && c.filed_on === DAY_OLD), r.body.context);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_NEW, reason: 'Warrick tapped the barn at 7:46 on the new day; the phone filed it under the old route' });
  ok('2. the preview shows the record, its original timestamp, where it is filed, and where it will be', r.body.can_commit === true &&
    /LOAD STARTED|load started/i.test(JSON.stringify(r.body.now)) && JSON.stringify(r.body.now).includes(TAP) && /Original/.test(JSON.stringify(r.body.will_be)), r.body);
  ok('   it shows the pay each rule would pay for the new day, before and after, and decides nothing', /Arrival-based: 7\.05 h/.test(r.body.consequence.join(' ')) &&
    /No pay amount is changed and no pay rule is chosen/.test(r.body.consequence.join(' ')), r.body.consequence);
  eq('   (looking changed nothing)', [raw.prepare(`SELECT COUNT(*) AS n FROM day_association_overrides`).get().n, rawEvent()], [0, rawBefore]);

  /* REFUSALS */
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_none', corrected_day: DAY_NEW, reason: 'no such record' });
  ok('3. a record that does not exist is refused', r.body.refusal.code === 'NO_SUCH_RECORD', r.body);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_OLD, reason: 'same day as now' });
  ok('4. the day it is already filed under is refused (SAME_DAY)', r.body.refusal.code === 'SAME_DAY', r.body);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: addDays(TODAY, 9), reason: 'a day that has not happened' });
  ok('5. a day that has not happened is refused', r.body.refusal.code === 'FUTURE_DAY', r.body);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: addDays(TODAY, -40), reason: 'a day with no route' });
  ok('6. a day on which the driver has no route is refused: nothing to file it under', r.body.refusal.code === 'NO_ROUTE_ON_THAT_DAY', r.body);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: 'soon', reason: 'not a day' });
  ok('7. a malformed day is refused', r.body.refusal.code === 'BAD_DAY', r.body);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_THIRD, reason: 'a day the timestamp does not agree with' });
  ok('8. a day the record’s own timestamp disagrees with needs an explicit acknowledgement', r.body.needs_ack.some((a) => a.code === 'TIMESTAMP_DISAGREES'), r.body.needs_ack);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_THIRD, reason: 'a day the timestamp does not agree with', confirm: true, write_key: 'day-key-00009' });
  ok('   and is not applied without it', r.status === 409 && r.error.code === 'ACK_REQUIRED' && raw.prepare(`SELECT COUNT(*) AS n FROM day_association_overrides`).get().n === 0, r.body);

  /* THE REPAIR */
  const why = 'Warrick tapped the barn at 7:46 on the new day; the phone filed it under the old route';
  const pv = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_NEW, reason: why });
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_NEW, reason: why, confirm: true, write_key: 'day-key-00001', preview_fingerprint: pv.body.fingerprint });
  ok('9. the confirmed repair is applied', r.status === 200 && r.body.committed === true && r.body.raw_record_changed === false && r.body.to.route_id === 'rte_new', r.body);
  const ov = raw.prepare(`SELECT * FROM day_association_overrides`).all();
  ok('10. the override row keeps the original filing, the record’s own timestamp, the corrected filing, who, when and why', ov.length === 1 &&
    ov[0].entity_id === 'rle_tap' && ov[0].original_route_id === 'rte_old' && ov[0].original_day === DAY_OLD && ov[0].original_at === TAP &&
    ov[0].corrected_route_id === 'rte_new' && ov[0].corrected_day === DAY_NEW && ov[0].actor === 'BRAY' && /phone filed it/.test(ov[0].reason) && !!ov[0].created_at, ov);
  eq('11. the raw record is byte-for-byte what it was (timestamp, route, filing)', rawEvent(), rawBefore);
  let threw = false;
  try { raw.exec(`UPDATE route_load_events SET route_id = 'rte_new' WHERE id = 'rle_tap'`); } catch { threw = true; }
  ok('    and the evidence table refuses an edit', threw, null);
  const aud = raw.prepare(`SELECT * FROM audit_log WHERE action = 'WRONG_DAY_REPAIRED'`).all();
  ok('12. an audit row says who, when, why, before and after', aud.length === 1 && aud[0].actor_id === 'BRAY' && JSON.parse(aud[0].before_json).day === DAY_OLD &&
    JSON.parse(aud[0].after_json).day === DAY_NEW && /phone filed it/.test(JSON.parse(aud[0].after_json).reason), aud);

  /* THE DAY READS HONOR IT */
  const a1 = await arrivalOf('rte_new');
  ok('13. the new day now has the barn arrival: the shift facts read the tap on its corrected route', a1.f.load_arrival_at === TAP && a1.arrival === TAP, a1);
  eq('    a read by operating day finds it under the new day and no longer under the old one', [await dayCount(DAY_NEW), await dayCount(DAY_OLD)], [1, 1]);
  const old1 = await arrivalOf('rte_old');
  ok('    the old route no longer owns it (its arrival is its own 12:30 tap)', old1.f.load_arrival_at === at(DAY_OLD, '12:30'), old1.f.load_arrival_at);
  const ev = await shiftEvidence(db, 'rte_new');
  ok('14. the shift evidence for the new day shows the BARN_ARRIVAL and what each pay rule would pay', ev.events.BARN_ARRIVAL && ev.events.BARN_ARRIVAL.at === TAP &&
    ev.pay.consequence.arrival_based.minutes === 423 && ev.pay.consequence.departure_based.minutes === 332, ev.pay);
  const dm = await dayMoney(db, DAY_NEW);
  const line = (dm.drivers || []).find((d) => d.driver_id === 'drv_w');
  ok('15. the day-money pay line reads the same arrival (start_basis arrival-based from the tap)', !!line && line.start_basis && line.start_basis.arrival_based.start_at === TAP, line && line.start_basis);

  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_NEW, reason: why, confirm: true, write_key: 'day-key-00001' });
  ok('16. the same key again is the same repair (replayed, one override row)', r.body.replayed === true && raw.prepare(`SELECT COUNT(*) AS n FROM day_association_overrides`).get().n === 1, r.body);
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_NEW, reason: 'again', confirm: true, write_key: 'day-key-00002' });
  ok('17. a second repair to the day it is already on is refused', r.status === 409 && r.error.code === 'SAME_DAY', r.body);

  /* MOVED BACK: the latest override wins, nothing is deleted */
  r = await repair({ kind: 'WRONG_DAY', entity_id: 'rle_tap', corrected_day: DAY_OLD, reason: 'I was wrong, it belongs on the old day', confirm: true, write_key: 'day-key-00003', ack: ['TIMESTAMP_DISAGREES'] });
  ok('18. moving it back is another row; the reads follow the latest, and both rows stay', r.status === 200 && raw.prepare(`SELECT COUNT(*) AS n FROM day_association_overrides`).get().n === 2 &&
    (await arrivalOf('rte_new')).arrival === null, r.body);
  threw = false;
  try { raw.exec(`DELETE FROM day_association_overrides`); } catch { threw = true; }
  ok('    the override table refuses a DELETE (and an UPDATE)', threw, null);
  threw = false;
  try { raw.exec(`UPDATE day_association_overrides SET corrected_day = '2000-01-01'`); } catch { threw = true; }
  ok('    (UPDATE)', threw, null);

}

/* =========================================================================== D. PARTIAL DRIVER PAY */
console.log('\n== D. PARTIAL DRIVER PAY ==');
{
  const { raw, db, call } = await world();
  const work = (id, driver, date, minutes, owed, extra = {}) => {
    ins(raw, 'employee_work', { id: 'wrk_' + id, driver_id: driver, work_date: date, minutes, source: 'MANUAL_CONFIRMED', evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
    ins(raw, 'employee_compensation', { id: 'cmp_' + id, driver_id: driver, work_id: 'wrk_' + id, work_date: date, minutes, hourly_cents: 1600, base_cents: owed, owed_cents: owed,
      source: 'SYSTEM_DERIVED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS, ...extra });
  };
  const pay = (body) => call(officeApi.onRequestPost, '/api/operator/back-office', { pay: body });
  const comp = (id) => raw.prepare(`SELECT paid_cents, payment_status, paid_at, paid_method FROM employee_compensation WHERE id = ?`).get(id);
  const rows = (id) => raw.prepare(`SELECT id, amount_cents, method, note, write_key, source, entered_by, paid_at FROM employee_compensation_payments WHERE compensation_id = ? ORDER BY rowid`).all(id);
  work('a', 'drv_a', DAY_OLD, 450, 12000);

  let r = await call(officeApi.onRequestGet, '/api/operator/back-office?view=pay-truth&compensation_id=cmp_a');
  let tr = r.data.truth;
  ok('0. the truth for a driver and day: owed, paid so far (none), still owed, components', r.status === 200 && tr.owed_cents === 12000 && tr.paid_cents === 0 &&
    tr.remaining_cents === 12000 && tr.state === 'NOT_PAID' && tr.components.labor_cents === 12000 && tr.components.bonus_cents === 0 && tr.payments.length === 0, tr);

  r = await call(repairApi.onRequestPost, '/api/operator/data-repair', { kind: 'PARTIAL_PAY', compensation_id: 'cmp_a', amount: '60', method: 'CASH', reason: 'the rest next week' });
  ok('1. the preview of a part-payment: PART PAID, $60.00 stays owed, never paid in full', r.body.can_commit === true && /PART PAID/.test(JSON.stringify(r.body.will_be)) &&
    /\$60\.00 stays owed/.test(r.body.consequence.join(' ')) && !/PAID IN FULL/.test(JSON.stringify(r.body.will_be)), r.body);
  eq('   (looking recorded nothing)', [comp('cmp_a').paid_cents, rows('cmp_a').length], [null, 0]);
  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '60' });
  ok('2. a part-payment with no reason is refused (it differs from the amount owed)', r.status === 400, r.body);

  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '60', reason: 'the rest next week', write_key: 'pay-key-0001' });
  ok('3. the first part-payment: recorded as PARTIAL, $60.00 of $120.00, $60.00 still owed', r.status === 200 && r.data.status === 'PARTIAL' && r.data.reads_as === 'PART PAID' &&
    r.data.paid_total_display === '60.00' && r.data.still_owed_display === '60.00' && r.data.owed_display === '120.00', r.data);
  eq('   it is its own row with its own key', rows('cmp_a').map((x) => [x.amount_cents, x.method, x.write_key, x.source, x.entered_by]), [[6000, 'CASH', 'pay-key-0001', 'PAYMENT', 'BRAY']]);
  eq('   the running total on the pay record', comp('cmp_a').paid_cents, 6000);
  r = await call(officeApi.onRequestGet, '/api/operator/back-office?view=people-to-pay');
  const person = (r.data.people || []).find((x) => x.compensation_id === 'cmp_a');
  ok('4. the pay list still has them, part paid, with $60.00 owed (not paid in full)', !!person && person.owed_display === '60.00' && person.part_paid === true && person.paid_so_far_display === '60.00', person);

  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '60', reason: 'the rest next week', write_key: 'pay-key-0001' });
  ok('5. the same key again is the same payment, not a second (replayed)', r.status === 200 && r.data.replayed === true && rows('cmp_a').length === 1 && comp('cmp_a').paid_cents === 6000, r.data);

  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', write_key: 'pay-key-0002' });
  ok('6. a "full pay" with a part-payment in place is refused with the amount still owed stated', r.status === 409 && r.error.code === 'PART_PAYMENT_EXISTS' &&
    /\$60\.00 is still owed/.test(r.error.message) && r.error.still_owed_cents === 6000 && rows('cmp_a').length === 1, r.body);
  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '120', write_key: 'pay-key-0002' });
  ok('   the full amount owed is refused the same way', r.status === 409 && r.error.code === 'PART_PAYMENT_EXISTS' && comp('cmp_a').paid_cents === 6000, r.body);
  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '70', write_key: 'pay-key-0002' });
  ok('7. more than is still owed is refused (OVER-PAY), with what is owed', r.status === 409 && r.error.code === 'OVERPAY' && /\$60\.00 is still owed/.test(r.error.message) && comp('cmp_a').paid_cents === 6000, r.body);
  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '0', write_key: 'pay-key-0002' });
  ok('   $0 is not a payment', r.status === 400, r.body);
  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '20', write_key: 'pay-key-0002' });
  ok('   less than what is left with no reason is refused', r.status === 400 && rows('cmp_a').length === 1, r.body);
  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '60', write_key: 'pay-key-0001-different' });
  ok('   nothing was written by any refusal', rows('cmp_a').length === 2, rows('cmp_a').length);
  /* that last call was a legitimate second payment with its own key: it closes the balance */
  ok('8. a payment with its own key may close ONLY the remaining balance: PAID, $120.00 of $120.00', r.status === 200 && r.data.status === 'PAID' && r.data.reads_as === 'PAID IN FULL' &&
    r.data.paid_total_display === '120.00' && r.data.still_owed_display === '0.00' && comp('cmp_a').paid_cents === 12000 && comp('cmp_a').payment_status === 'PAID', r.data);
  eq('   two payments, each its own row, summing to what was owed', rows('cmp_a').map((x) => x.amount_cents), [6000, 6000]);
  r = await pay({ compensation_id: 'cmp_a', method: 'CASH', amount: '1', write_key: 'pay-key-0003' });
  ok('9. paid in full: another payment is refused (ALREADY_PAID_IN_FULL)', r.status === 409 && r.error.code === 'ALREADY_PAID_IN_FULL' && rows('cmp_a').length === 2, r.body);
  r = await pay({ compensation_id: 'cmp_a', method: 'VENMO' });
  ok('10. and a repeat with no key is the old answer: already recorded as paid', r.data.already === true && /already recorded as paid/i.test(r.data.note) && r.data.status === undefined, r.data);
  r = await call(officeApi.onRequestGet, '/api/operator/back-office?view=people-to-pay');
  ok('11. paid in full: nobody is owed', !(r.data.people || []).some((x) => x.compensation_id === 'cmp_a'), r.data.people);
  const aud = raw.prepare(`SELECT * FROM audit_log WHERE action = 'COMPENSATION_PAID' AND entity_id = 'cmp_a' ORDER BY rowid`).all();
  ok('12. each payment is audited: who, when, how much, what was left', aud.length === 2 && aud[0].actor_id === 'BRAY' && JSON.parse(aud[0].after_json).remaining_cents === 6000 &&
    JSON.parse(aud[1].after_json).remaining_cents === 0 && JSON.parse(aud[1].after_json).status === 'PAID', aud.map((a) => a.after_json));

  /* THE FIRST PAYMENT KEEPS ITS OLD RULE: what was actually handed over, with a reason */
  work('b', 'drv_w', DAY_OLD, 375, 10000);
  r = await pay({ compensation_id: 'cmp_b', method: 'VENMO', amount: '122.67', reason: 'Warrick says he received $122.67', write_key: 'pay-key-0101' });
  ok('13. a first payment of more than owed, with a reason, is recorded as it happened (PAID)', r.status === 200 && r.data.status === 'PAID' && comp('cmp_b').paid_cents === 12267, r.data);
  r = await pay({ compensation_id: 'cmp_b', method: 'VENMO', amount: '1', write_key: 'pay-key-0102' });
  ok('    and nothing more can be paid on it', r.status === 409 && r.error.code === 'ALREADY_PAID_IN_FULL', r.body);

  /* THE A1 ANSWER IS KEPT FOR A CALLER THAT SENDS NO KEY */
  work('c', 'drv_a', DAY_THIRD, 450, 12000);
  await pay({ compensation_id: 'cmp_c', method: 'CASH', amount: '60', reason: 'rest next week' });
  r = await pay({ compensation_id: 'cmp_c', method: 'CASH', amount: '60', reason: 'the rest' });
  ok('14. with no key, a second pay is the old PARTIAL answer and writes nothing (it may be a retry)', r.data.already === true && r.data.status === 'PARTIAL' &&
    r.data.still_owed_display === '60.00' && rows('cmp_c').length === 1, r.data);

  /* NOTHING OWED: a payment of $0.00 is recorded as paid, with no payment row (the old behavior) */
  work('z', 'drv_a', addDays(TODAY, -60), 15, 0);
  r = await pay({ compensation_id: 'cmp_z', method: 'CASH', write_key: 'pay-key-0601' });
  ok('14b. a pay record with nothing owed is closed as PAID, with no payment row to itemize', r.status === 200 && r.data.status === 'PAID' && comp('cmp_z').paid_cents === 0 && rows('cmp_z').length === 0, r.data);
  r = await pay({ compensation_id: 'cmp_z', method: 'CASH', write_key: 'pay-key-0602' });
  ok('    and it cannot be paid again', r.status === 409 && r.error.code === 'ALREADY_PAID_IN_FULL', r.body);

  /* THE DATABASE HOLDS THE SAME LINE */
  work('d', 'drv_a', addDays(TODAY, -40), 450, 12000);
  await pay({ compensation_id: 'cmp_d', method: 'CASH', amount: '60', reason: 'half', write_key: 'pay-key-0201' });
  let threw = null;
  try { raw.exec(`INSERT INTO employee_compensation_payments (id, compensation_id, driver_id, amount_cents, entered_by, created_at) VALUES ('cpay_x', 'cmp_d', 'drv_a', 6001, 'T', 'now')`); } catch (e) { threw = String(e.message); }
  ok('15. the table itself refuses a later payment past what is owed', /OVERPAY/.test(threw || ''), threw);
  threw = null;
  try { raw.exec(`UPDATE employee_compensation_payments SET amount_cents = 1`); } catch (e) { threw = String(e.message); }
  ok('    and an edit of a payment', /evidence/.test(threw || ''), threw);
  threw = null;
  try { raw.exec(`DELETE FROM employee_compensation_payments`); } catch (e) { threw = String(e.message); }
  ok('    and a delete', /evidence/.test(threw || ''), threw);
  threw = null;
  try { raw.exec(`UPDATE employee_compensation SET paid_cents = 100, paid_at = '2030-01-01', paid_method = 'CASH' WHERE id = 'cmp_d'`); } catch (e) { threw = String(e.message); }
  ok('    and lowering a recorded payment on the pay record', /already recorded/.test(threw || ''), threw);
  threw = null;
  try { raw.exec(`UPDATE employee_compensation SET paid_cents = 9999, paid_at = '2030-01-01', paid_method = 'CASH' WHERE id = 'cmp_d'`); } catch (e) { threw = String(e.message); }
  ok('    and raising it to a figure no payment row backs', /already recorded/.test(threw || ''), threw);
  threw = null;
  try { raw.exec(`UPDATE employee_compensation SET paid_cents = NULL, paid_at = NULL, paid_method = NULL WHERE id = 'cmp_d'`); } catch (e) { threw = String(e.message); }
  ok('    and clearing it', /already recorded/.test(threw || ''), threw);

  /* TWO PAYMENTS IN FLIGHT FOR THE LAST $60: exactly one lands */
  const racers = await Promise.all([
    recordPayment(db, { compensation_id: 'cmp_d', method: 'CASH', amount: '60', write_key: 'pay-key-0301' }, { identity: 'BRAY' }),
    recordPayment(db, { compensation_id: 'cmp_d', method: 'VENMO', amount: '60', write_key: 'pay-key-0302' }, { identity: 'LYLE' })
  ]);
  const landed = racers.filter((x) => x.status === 200 && x.body.committed === true).length;
  ok('16. two payments racing for the last $60.00: one lands, the other is refused, nothing is paid twice', landed === 1 && comp('cmp_d').paid_cents === 12000 && rows('cmp_d').length === 2,
    { statuses: racers.map((x) => x.status), paid: comp('cmp_d').paid_cents, rows: rows('cmp_d').length });

  /* HISTORY NEEDS NO BACKFILL (operator-release-b-2). Migration 0092 is schema only. A record paid before payments were
     itemized has paid_cents and no payment row; it reads correctly, and the first further payment itemizes the earlier amount
     itself, in the same batch, as one PRE_ITEMIZED row. */
  const mig = readFileSync(join(ROOT, 'migrations', '0092_data_repair.sql'), 'utf8');
  ok('17. migration 0092 writes no rows: no INSERT or UPDATE statement outside its triggers', !/^\s*(INSERT|UPDATE|DELETE)\b/im.test(mig.replace(/CREATE TRIGGER[\s\S]*?\nEND;/g, '')), null);
  work('e', 'drv_a', addDays(TODAY, -50), 450, 12000, { paid_cents: 6000, paid_at: DAY_OLD, paid_method: 'VENMO', payment_status: 'PARTIAL' });
  eq('    a record paid before payments were itemized has no payment row', rows('cmp_e').length, 0);
  const truthE = await payTruth(db, 'cmp_e');
  eq('    and reads PART PAID from paid_cents: $60.00 of $120.00, $60.00 owed', [truthE.state_words, truthE.paid_cents, truthE.remaining_cents, truthE.unitemized_cents], ['PART PAID', 6000, 6000, 6000]);
  r = await pay({ compensation_id: 'cmp_e', method: 'CASH', amount: '60', write_key: 'pay-key-0401' });
  ok('    the part-payment made before this release can be completed WITHOUT any backfill', r.status === 200 && r.data.status === 'PAID' && comp('cmp_e').paid_cents === 12000, r.data);
  eq('    it itemized the earlier amount first, then the new payment: two rows summing to what was owed',
    rows('cmp_e').map((x) => [x.amount_cents, x.source]), [[6000, 'PRE_ITEMIZED'], [6000, 'PAYMENT']]);
  eq('    and nothing is left un-itemized', (await payTruth(db, 'cmp_e')).unitemized_cents, 0);
  r = await pay({ compensation_id: 'cmp_e', method: 'CASH', amount: '1', write_key: 'pay-key-0402' });
  ok('    paid in full: another payment is refused', r.status === 409 && r.error.code === 'ALREADY_PAID_IN_FULL' && rows('cmp_e').length === 2, r.body);

  /* THE OPTIONAL SCRIPT (scripts/backfill-0092-pay-payments.sql), run as written against the real schema */
  const script = readFileSync(join(ROOT, 'scripts', 'backfill-0092-pay-payments.sql'), 'utf8');
  work('g', 'drv_a', addDays(TODAY, -49), 450, 12000, { paid_cents: 12000, paid_at: DAY_OLD, paid_method: 'CASH', payment_status: 'PAID' });
  work('h', 'drv_a', addDays(TODAY, -48), 300, 8000);   // never paid: must get no row
  const before = raw.prepare(`SELECT id, paid_cents, owed_cents, payment_status, updated_at FROM employee_compensation ORDER BY id`).all();
  raw.exec(script);
  eq('17b. the optional script itemizes a record paid before 0092 as one PRE_ITEMIZED row, with the record’s own date and method',
    rows('cmp_g').map((x) => [x.amount_cents, x.source, x.method, x.paid_at]), [[12000, 'PRE_ITEMIZED', 'CASH', DAY_OLD]]);
  eq('     a record never paid gets no row', rows('cmp_h').length, 0);
  eq('     a record the code already itemized is not itemized again', rows('cmp_e').map((x) => x.source), ['PRE_ITEMIZED', 'PAYMENT']);
  const n1 = raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation_payments`).get().n;
  raw.exec(script);
  eq('     run twice, it writes nothing the second time', raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation_payments`).get().n, n1);
  eq('     and it changes no pay record', raw.prepare(`SELECT id, paid_cents, owed_cents, payment_status, updated_at FROM employee_compensation ORDER BY id`).all(), before);
  eq('     every paid record now has its payments summing to paid_cents',
    raw.prepare(`SELECT c.id FROM employee_compensation c JOIN (SELECT compensation_id, SUM(amount_cents) AS s FROM employee_compensation_payments GROUP BY compensation_id) p ON p.compensation_id = c.id WHERE c.paid_cents IS NOT NULL AND c.paid_cents <> p.s`).all(), []);

  /* THE DAY'S PAY LINE READS PART PAID */
  ins(raw, 'routes', { id: 'rte_pay', route_date: DAY_OLD, driver_id: 'drv_a', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  raw.prepare(`UPDATE employee_compensation SET payment_status = payment_status WHERE id = 'cmp_a'`).run();
  const dm = await dayMoney(db, DAY_OLD);
  const lineC = (dm.drivers || []).find((d) => d.driver_id === 'drv_a');
  ok('18. the day’s pay line reads PAID for a paid-in-full record (not part paid)', !!lineC && lineC.pay_state === 'PAID' && lineC.paid_word === 'PAID', lineC && [lineC.pay_state, lineC.paid_word]);
  work('f', 'drv_w', DAY_THIRD, 300, 8000);
  await pay({ compensation_id: 'cmp_f', method: 'CASH', amount: '30', reason: 'part now', write_key: 'pay-key-0501' });
  ins(raw, 'routes', { id: 'rte_pay_w', route_date: DAY_THIRD, driver_id: 'drv_w', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  const dm2 = await dayMoney(db, DAY_THIRD);
  const lineW = (dm2.drivers || []).find((d) => d.driver_id === 'drv_w');
  ok('19. a part-paid record reads PART PAID on the day’s pay line, never PAID', !!lineW && lineW.pay_state === 'PART_PAID' && lineW.paid_word === 'PART PAID' && lineW.paid === false &&
    lineW.still_owed_cents === 5000, lineW && [lineW.pay_state, lineW.paid_word, lineW.still_owed_cents]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
