/* UNIVERSAL TASK ACTIONS: SNOOZE, RESOLVE, DON'T ASK AGAIN (notify-deeplink-1, owner addendum E).
 *
 * The canonical attention items are operator_obligations and problems (exceptions). Notifications, feed
 * rows and TODAY cards are doorways into them. Three things can be done to any one of them, the same
 * three everywhere:
 *
 *   SNOOZE          this occurrence returns at a chosen time; hidden from TODAY and NEXT until then
 *   RESOLVE         closes this occurrence, records who and when, never fabricates evidence
 *   DON'T ASK AGAIN closes THIS occurrence and stops THIS occurrence (same type + entity) being raised again;
 *                   never the category, never another entity
 *
 * No migration: SNOOZE and DON'T ASK AGAIN are rows of operator_settings; RESOLVE uses the columns the
 * tables already have. Plus the owner split: a Bray-only task is absent from Lyle's default TODAY and
 * vice versa, shared tasks are in both, and VIEW ALL shows everything.
 *
 *   node tests/backend/task-actions.test.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { raiseMany, raiseStatement } from '../../functions/_lib/obligations.mjs';
import { syncOperatorEvents, eventFeed } from '../../functions/_lib/operator-events.mjs';
import { alertStatus } from '../../functions/_lib/notify-target.mjs';
import { applyTaskAction, snoozedTasks, parseTaskId, suppressKey, snoozeUntil } from '../../functions/_lib/task-actions.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
const taskApi = await import('../../functions/api/operator/task-action.js');
const todayApi = await import('../../functions/api/operator/today.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const today = businessToday();
const NOW = new Date().toISOString();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOKENS = { OPERATOR: 'hsfo_test_lyle', BRAY: 'hsfo_test_bray' };
function world() {
  const { raw, db } = freshDb();
  for (const [identity, token] of Object.entries(TOKENS)) {
    ins(raw, 'operator_devices', { id: 'dev_' + identity, identity, device_token_hash: sha(token), active: 1, created_at: NOW });
  }
  return { raw, db };
}
const env = (db) => ({ HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin-secret' });
async function act(db, who, body) {
  const res = await taskApi.onRequestPost({ request: new Request('https://x/api/operator/task-action', { method: 'POST',
    headers: { Authorization: 'Bearer ' + (TOKENS[who] || 'bad'), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    env: env(db), params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => ({}));
  return { status: res.status, data: j.data || j };
}
async function todayAs(db, who, qs = '') {
  const res = await todayApi.onRequestGet({ request: new Request('https://x/api/operator/today' + qs, { headers: { Authorization: 'Bearer ' + TOKENS[who] } }),
    env: env(db), params: {}, waitUntil: () => {} });
  const j = await res.json();
  return j.data || j;
}
const cardsOf = (body) => (body.needs_you || []).flatMap((n) => n.card_keys || []);
const oblOf = (raw, type, entity) => raw.prepare(`SELECT * FROM operator_obligations WHERE type = ? AND entity_id = ? ORDER BY created_at DESC`).all(type, entity);
const day1 = addDays(today, 1), day2 = addDays(today, 2);
/* DAY_STAFFING is Bray's (owner rule 2026-10-11): the sections that use it as their vehicle act as BRAY. */
const need = (date) => ({ type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: date, urgency: 'HIGH', summary: 'STAFFING SHORT' });

/* A route day with one stop, so an exception has somewhere to hang. */
function stopFixture(raw, id, date) {
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: 'Silas Fixture', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: NOW, updated_at: NOW });
  ins(raw, 'orders', { id: 'ord_' + id, canonical_key: 'k_' + id, customer_name: 'Nancy Fields', phone: '404-555-0177', address: '1 Test Rd', package: 'JUNIOR',
    service: 'STACKED', order_status: 'ASSIGNED', requested_date: date, planned_date: date, amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  ins(raw, 'routes', { id: 'rte_' + id, route_date: date, driver_id: 'drv_' + id, status: 'APPROVED', version: 1, created_at: NOW, updated_at: NOW });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: 'rte_' + id, order_id: 'ord_' + id, stop_sequence: 1, load_index: 1, status: 'PENDING', created_at: NOW, updated_at: NOW });
}

console.log('\n== 1. RESOLVE closes this occurrence, records who and when, and every surface agrees ==');
{
  const { raw, db } = world();
  await raiseMany(db, [need(day1)]);
  await syncOperatorEvents(db, {}, { now: NOW, today, throttle: false, push: false });
  const obl = oblOf(raw, 'DAY_STAFFING', day1)[0];
  const ev = raw.prepare(`SELECT id FROM operator_events WHERE obligation_id = ?`).get(obl.id);
  const before = await todayAs(db, 'BRAY');
  ok('setup: the task is a card on Bray’s TODAY and an active alert in his feed',
     cardsOf(before).includes('obl:' + obl.id) && (await eventFeed(db, { identity: 'BRAY' })).some((r) => r.id === ev.id && r.active));
  const r = await act(db, 'BRAY', { task_id: 'obl:' + obl.id, action: 'RESOLVE' });
  eq('Bray resolves it', [r.status, r.data.closed, r.data.completed_by], [200, true, 'BRAY']);
  const row = oblOf(raw, 'DAY_STAFFING', day1)[0];
  eq('  it records who and when, and the evidence says a person did it (nothing invented)', [row.completed_by, !!row.completed_at, row.evidence_ref], ['BRAY', true, 'MANUAL_RESOLVE']);
  ok('  TODAY no longer carries it', !cardsOf(await todayAs(db, 'BRAY')).includes('obl:' + obl.id));
  const feed = (await eventFeed(db, { identity: 'BRAY' })).find((x) => x.id === ev.id);
  ok('  the feed row is resolved (the sync ran with the action), no longer asking for anything', feed && !feed.active, feed && feed.active);
  const st = await alertStatus(db, ev.id);
  ok('  the alert’s tap target says who and when: "Already handled: ... by Bray at ..."',
     st.open === false && /^Already handled: this was marked done by Bray at /.test(st.line), st);
  eq('  resolving again is "already handled", not an error', (await act(db, 'BRAY', { task_id: 'obl:' + obl.id, action: 'RESOLVE' })).data.already, true);
  ok('  the audit log has it', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'TASK_RESOLVED' AND entity_id = ?`).get(obl.id).n === 1);
}

console.log('\n== 2. RESOLVE on a problem (an exception) ==');
{
  const { raw, db } = world();
  stopFixture(raw, 'e1', day1);
  ins(raw, 'exceptions', { id: 'exc_c', route_stop_id: 'stp_e1', order_id: 'ord_e1', severity: 'CRITICAL', type: 'COMPLAINT', message: 'x', resolved: 0, created_at: NOW });
  await syncOperatorEvents(db, {}, { now: NOW, today, throttle: false, push: false });
  const evId = raw.prepare(`SELECT id FROM operator_events WHERE state_key = 'EXC:exc_c'`).get().id;
  ok('setup: the problem is a card on Lyle’s TODAY', cardsOf(await todayAs(db, 'OPERATOR')).includes('exc:exc_c'));
  const r = await act(db, 'OPERATOR', { task_id: 'exc:exc_c', action: 'RESOLVE', note: 'Called Nancy, fixed' });
  eq('Lyle resolves it', [r.status, r.data.closed], [200, true]);
  const e = raw.prepare(`SELECT resolved, resolved_by, resolved_at, resolution_note FROM exceptions WHERE id = 'exc_c'`).get();
  eq('  who, when and his own note are recorded', [e.resolved, e.resolved_by, !!e.resolved_at, e.resolution_note], [1, 'OPERATOR', true, 'Called Nancy, fixed']);
  ok('  gone from TODAY', !cardsOf(await todayAs(db, 'OPERATOR')).includes('exc:exc_c'));
  const st = await alertStatus(db, evId);
  ok('  and the alert’s tap says who and when', st.open === false && /^Already handled: the problem was marked fixed by Lyle at /.test(st.line), st);
}

console.log('\n== 3. SNOOZE hides this occurrence from TODAY and NEXT until its time ==');
{
  const { raw, db } = world();
  await raiseMany(db, [need(day1)]);
  const obl = oblOf(raw, 'DAY_STAFFING', day1)[0];
  const key = 'obl:' + obl.id;
  const b0 = await todayAs(db, 'BRAY');
  ok('setup: visible, and in the obligations NEXT is drawn from', cardsOf(b0).includes(key) && b0.obligations.some((o) => o.id === obl.id));
  const r = await act(db, 'BRAY', { task_id: key, action: 'SNOOZE', preset: '2H' });
  ok('Bray snoozes it for two hours', r.status === 200 && Date.parse(r.data.until) - Date.now() > 110 * 60000 && Date.parse(r.data.until) - Date.now() <= 121 * 60000, r.data);
  const b1 = await todayAs(db, 'BRAY');
  ok('  hidden from TODAY’s cards', !cardsOf(b1).includes(key), cardsOf(b1));
  ok('  hidden from the obligations NEXT is drawn from', !b1.obligations.some((o) => o.id === obl.id));
  eq('  and said out loud, not silently dropped', b1.snoozed_count >= 1, true);
  eq('  nothing was closed or lost: the obligation is still open', oblOf(raw, 'DAY_STAFFING', day1)[0].completed_at, null);
  await syncOperatorEvents(db, {}, { now: NOW, today, throttle: false, push: false });
  const evId = raw.prepare(`SELECT id FROM operator_events WHERE obligation_id = ?`).get(obl.id).id;
  const st = await alertStatus(db, evId);
  ok('  tapping its alert still lands on it, with a plain line that it is snoozed (not "handled")', st.open === true && /^Snoozed by Bray until /.test(st.note), st);
  /* Its time comes. */
  raw.prepare(`UPDATE operator_settings SET value_json = ? WHERE key = ?`).run(JSON.stringify({ until: new Date(Date.now() - 60000).toISOString(), by: 'BRAY', at: NOW }), 'task_snooze:' + key);
  const b2 = await todayAs(db, 'BRAY');
  ok('  when the time passes it is simply back, on TODAY and in NEXT', cardsOf(b2).includes(key) && b2.obligations.some((o) => o.id === obl.id));
  eq('a snooze needs a future time, within 45 days; presets are 2 hours, tomorrow 8 AM, next week 8 AM',
     [snoozeUntil({ until: new Date(Date.now() - 1000).toISOString() }), snoozeUntil({ until: new Date(Date.now() + 90 * 86400000).toISOString() }),
      /T1[2-3]:00:00\.000Z$/.test(snoozeUntil({ preset: 'TOMORROW' })), /T1[2-3]:00:00\.000Z$/.test(snoozeUntil({ preset: 'WEEK' }))], [null, null, true, true]);
  eq('  (8 AM Eastern is 12:00 or 13:00 UTC)', (await act(db, 'BRAY', { task_id: key, action: 'SNOOZE', preset: 'NEVER' })).status, 400);
  ok('a promise or a late driver (no record to close) can be snoozed, and cannot be resolved',
     (await act(db, 'BRAY', { task_id: 'stop:stp_x', action: 'SNOOZE', preset: 'TOMORROW' })).status === 200 &&
     (await act(db, 'BRAY', { task_id: 'stop:stp_x', action: 'RESOLVE' })).status === 400);
  eq('  snoozes are read back by key', [...(await snoozedTasks(db)).keys()].sort(), ['stop:stp_x']);
}

console.log('\n== 4. DON’T ASK AGAIN closes THIS occurrence and only this occurrence ==');
{
  const { raw, db } = world();
  await raiseMany(db, [need(day1), need(day2)]);
  await syncOperatorEvents(db, {}, { now: NOW, today, throttle: false, push: false });
  const o1 = oblOf(raw, 'DAY_STAFFING', day1)[0];
  const r = await act(db, 'BRAY', { task_id: 'obl:' + o1.id, action: 'DONT_ASK_AGAIN', note: 'I have this one' });
  eq('Bray says don’t ask again about day 1’s staffing', [r.status, r.data.closed], [200, true]);
  const row = oblOf(raw, 'DAY_STAFFING', day1)[0];
  eq('  it is closed by him, evidence says so', [row.completed_by, row.evidence_ref], ['BRAY', 'MANUAL_DONT_ASK_AGAIN']);
  const again = await raiseMany(db, [need(day1)]);
  eq('  the derivation that would raise it again is refused: no new occurrence', [again[0].suppressed, oblOf(raw, 'DAY_STAFFING', day1).length, oblOf(raw, 'DAY_STAFFING', day1).filter((x) => !x.completed_at).length], [true, 1, 0]);
  const stmt = raiseStatement(db, need(day1));
  const sres = await stmt.run();
  eq('  and so is the batch-statement path', [sres.meta.changes, oblOf(raw, 'DAY_STAFFING', day1).filter((x) => !x.completed_at).length], [0, 0]);
  ok('  the same type on ANOTHER entity (another day) is untouched, open and on TODAY', oblOf(raw, 'DAY_STAFFING', day2).filter((x) => !x.completed_at).length === 1 &&
     cardsOf(await todayAs(db, 'BRAY')).includes('obl:' + oblOf(raw, 'DAY_STAFFING', day2)[0].id));
  const plan = await raiseMany(db, [{ type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: day1, urgency: 'HIGH', summary: 'A new plan' }]);
  ok('  ANOTHER type on the same entity (that day\u2019s new plan) is untouched: raised normally', plan[0].created === true && !plan[0].suppressed);
  const day3 = addDays(today, 3);
  const fresh = await raiseMany(db, [need(day3)]);
  ok('  and the category is not suppressed: a new day is raised normally', fresh[0].created === true && !fresh[0].suppressed);
  eq('  the suppression is one named row, and nothing broader', raw.prepare(`SELECT key FROM operator_settings WHERE key LIKE 'task_suppress:%'`).all().map((x) => x.key),
     [suppressKey('DAY_STAFFING', 'delivery_date', day1)]);
  await syncOperatorEvents(db, {}, { now: NOW, today, throttle: false, push: false });
  const evId = raw.prepare(`SELECT id FROM operator_events WHERE state_key = ?`).get('STAFFING:' + day1).id;
  const st = await alertStatus(db, evId);
  ok('  its alert’s tap says it was set aside, by whom and when', st.open === false && /^Already handled: this was set aside and will not be asked again by Bray at /.test(st.line), st);
  /* A problem. */
  stopFixture(raw, 'e2', day1);
  ins(raw, 'exceptions', { id: 'exc_d', route_stop_id: 'stp_e2', order_id: 'ord_e2', severity: 'CRITICAL', type: 'DAMAGE', message: 'x', resolved: 0, created_at: NOW });
  ins(raw, 'exceptions', { id: 'exc_e', route_stop_id: 'stp_e2', order_id: 'ord_e2', severity: 'CRITICAL', type: 'DAMAGE', message: 'y', resolved: 0, created_at: NOW });
  const d = await act(db, 'OPERATOR', { task_id: 'exc:exc_d', action: 'DONT_ASK_AGAIN' });
  eq('a problem: closed for good, the OTHER problem about the same stop is still open',
     [d.data.closed, raw.prepare(`SELECT resolved FROM exceptions WHERE id = 'exc_d'`).get().resolved, raw.prepare(`SELECT resolved FROM exceptions WHERE id = 'exc_e'`).get().resolved], [true, 1, 0]);
}

console.log('\n== 5. the owner split, and VIEW ALL ==');
{
  const { raw, db } = world();
  stopFixture(raw, 'o1', today);
  ins(raw, 'exceptions', { id: 'exc_lyle', route_stop_id: 'stp_o1', order_id: 'ord_o1', severity: 'CRITICAL', type: 'COMPLAINT', message: 'x', resolved: 0, created_at: NOW });
  ins(raw, 'exceptions', { id: 'exc_bray', route_stop_id: 'stp_o1', order_id: 'ord_o1', severity: 'WARN', type: 'PAYMENT_MISMATCH', message: 'x', resolved: 0, created_at: NOW });
  ins(raw, 'service_recovery', { id: 'rec_s', original_order_id: 'ord_o1', original_date: today, reason: 'Short', status: 'OPEN', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: NOW, updated_at: NOW });
  const lyle = await todayAs(db, 'OPERATOR'), bray = await todayAs(db, 'BRAY');
  const types = (b) => (b.needs_you || []).map((n) => n.type);
  ok('a Lyle task (a complaint) is on Lyle’s default TODAY and not on Bray’s', cardsOf(lyle).includes('exc:exc_lyle') && !cardsOf(bray).includes('exc:exc_lyle'));
  ok('a Bray task (a payment that does not match) is on Bray’s and not on Lyle’s', cardsOf(bray).includes('exc:exc_bray') && !cardsOf(lyle).includes('exc:exc_bray'));
  ok('a shared task (a customer’s make-up delivery) is on both', types(lyle).includes('SERVICE_RECOVERY_DUE') && types(bray).includes('SERVICE_RECOVERY_DUE'), [types(lyle), types(bray)]);
  eq('each is told how many are the other person’s, so a quiet screen is not mistaken for an empty day', [lyle.other_owner, lyle.other_owner_count >= 1, bray.other_owner, bray.other_owner_count >= 1], ['BRAY', true, 'OPERATOR', true]);
  const lyleAll = await todayAs(db, 'OPERATOR', '?view=all');
  ok('VIEW ALL shows everything on Lyle’s screen, Bray’s payment included', cardsOf(lyleAll).includes('exc:exc_bray') && cardsOf(lyleAll).includes('exc:exc_lyle') && lyleAll.view_all === true);
  const brayAll = await todayAs(db, 'BRAY', '?view=all');
  ok('  and on Bray’s, Lyle’s complaint included', cardsOf(brayAll).includes('exc:exc_lyle') && cardsOf(brayAll).includes('exc:exc_bray'));
  ok('  the default screen is unchanged by having looked', !cardsOf(await todayAs(db, 'OPERATOR')).includes('exc:exc_bray'));
  const admin = await (await todayApi.onRequestGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer test-admin-secret' } }), env: env(db), params: {}, waitUntil: () => {} })).json();
  ok('  the admin identity already sees all (nothing to toggle)', cardsOf(admin.data || admin).includes('exc:exc_bray') && cardsOf(admin.data || admin).includes('exc:exc_lyle'));
}

console.log('\n== 6. the endpoint ==');
{
  const { raw, db } = world();
  await raiseMany(db, [need(day1)]);
  const id = 'obl:' + oblOf(raw, 'DAY_STAFFING', day1)[0].id;
  eq('no login, no action', (await act(db, 'NOBODY', { task_id: id, action: 'RESOLVE' })).status, 401);
  eq('an action that does not exist is refused', (await act(db, 'OPERATOR', { task_id: id, action: 'DELETE' })).status, 400);
  eq('a task that is not a task is refused', (await act(db, 'OPERATOR', { task_id: 'nonsense', action: 'RESOLVE' })).status, 400);
  eq('a task that is not here is refused, never invented', (await act(db, 'OPERATOR', { task_id: 'obl:obl_nope', action: 'RESOLVE' })).status, 400);
  eq('parseTaskId reads the five kinds of card key', ['obl:a', 'exc:b', 'stop:c', 'drop:d', 'late:e', 'queue:f'].map((k) => !!parseTaskId(k)), [true, true, true, true, true, false]);
  const mig = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  eq('task-actions added no migration: 0095 (availability audit) is still on the line, and the last is 0130 (split-pay-1: 0130 payment_parts, additive; move-stop-1: 0129 stop_moves, additive; barn-checkin-1: 0128 shift_events + route_load_events location columns, additive; rev365-1: 0127 revenue_history_rows, additive; 0126 is clock-in-1, not on this base; price-photo-1: 0125 photo_assets stack photo columns, additive; 0122-0124 are wood-from-order-1 and day-recovery-1, not on this base; live-dispatch-1: 0121 route_stops door outcome columns + live_adds, additive; no-idle-1: 0120 order_time_windows + early_arrival_asks, additive (renumbered from 0119); maps-cost-1: 0119 travel_matrix_usage + rolling_auto_answers, additive; on-time-1: 0118 driver_time_reports, additive; split-order-1: 0117 order_split_parts + the one-worker trigger with the Operator split as its one exception; extra-work-hourly-1: 0116 order_extra_work + orders.extra_work_cents, additive; route-change-notice-1: 0115 driver_notifications.stops_json, additive; order-photos-1: 0114 the photos on the order, additive; quo-send-1: 0113 Quo sends, webhook dedupe and inbound-text columns, additive; wood-at-barn-1: 0112 the wood the driver says at the barn, additive; wood-type-1: 0111 the two woods, a new standards revision and orders/route_stops.wood_type; address-truth-1: 0110 the address check, additive; 0109 is access-notes-1, another branch; books-rhythm-1: 0108 close the books, additive; 0107 schedule-calendar-1 second availability window + calendar plan snapshot; truck-pick-1: 0106 the driver picks his truck, DRIVER_CHOSE; release C: 0105 the driver push subscriptions and driver alerts; 0103 the order visits, one order in several trips by the same driver; 0104 the service_defaulted column, STACKED by default; 0100 the new-day proposals, 0101 the delivered-before-answer fee outcome, 0102 the location day facts; 0099 was the day close-out; 0097 referral bonuses, 0098 is the notification-escalation branch)',
    [mig.some((f) => f.startsWith('0095_availability_audit')), mig[mig.length - 1].slice(0, 4)], [true, '0130']);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
