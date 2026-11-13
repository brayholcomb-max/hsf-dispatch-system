/* APPROVE & SEND TRUTH (Q3, approve-send-truth-1, Operator 5.0H.107)
 *
 * Owner, Saturday 10/3: the review said "Customer promises: all good" and offered APPROVE & SEND,
 * and the server refused the day; after the fix the same tap replayed the old refusal; the success
 * was two messages; SAVE AND REPLAN did not visibly replan; nothing flagged times already passed.
 *
 * What this proves, server side (the browser half is tests/browser/approve-send-truth.browser.mjs):
 *   S4  GET /api/operator/plan carries `send_check`, the approval's OWN validator run on the plan it
 *       offers; the approval refuses with exactly those blockers. One contract.
 *   S2  every blocker carries who acts and one FIX that opens an existing screen; every refusal kind
 *       day-commit can produce has a mapping, so no blocker is a dead end.
 *   S3  a refused key is re-checked, never replayed; a COMMITTED key is replayed (no double send).
 *   S1  `send_outcome` is SENT (version, time, drivers) / NOT_SENT / BLOCKED / READY from the server.
 *   S5  `plan_ledger`: SAVE & RE-PLAN is answered "Replanned … plan N" or "No change to the plan".
 *   S6  on the plan's own day, times already behind the clock block the send; PLAN FROM NOW fixes it;
 *       acknowledging is accepted only for a driver who really left the barn.
 *
 * Two tiers: the real schema in memory (pure rules, no server), then the API on a LOCAL dev server.
 * Fixture days come from tests/fixture-day.mjs emptyDays(). Nothing here talks to production: the
 * API tier refuses to run against anything but a loopback address, and the test clock it uses
 * (X-HSF-Test-Now) is honoured only with HSF_TEST_CONTROLS, which production never has.
 *
 *   node tests/backend/approve-send-truth.test.mjs        (API=http://127.0.0.1:8788)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { freshDb, ins } from './_memory-db.mjs';
import { sendCheck, pastTimes, fixFor, FIXES, testNowMs } from '../../functions/_lib/send-check.mjs';
import { planSignature, notePlan, requestReplan, sendOutcome } from '../../functions/_lib/send-outcome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* ======================================================================== IN MEMORY */
console.log('\n== S2: every blocker has a FIX, and every refusal kind the approval can produce is mapped ==');
{
  const src = readFileSync(new URL('../../functions/_lib/day-commit.mjs', import.meta.url), 'utf8');
  const fnStart = src.indexOf('export async function preflight(');
  const fnEnd = src.indexOf('export async function buildCommit(');
  const body = src.slice(fnStart, fnEnd);
  const kinds = [...new Set([...body.matchAll(/problems\.push\(\{\s*kind:\s*'([A-Z_]+)'/g)].map((m) => m[1])
    .concat([...body.matchAll(/kind:\s*opts\.length > 1 \? '([A-Z_]+)' : '([A-Z_]+)'/g)].flatMap((m) => [m[1], m[2]])))];
  ok('day-commit preflight problem kinds were found in the source (' + kinds.length + ')', kinds.length >= 15, kinds);
  const unmapped = kinds.filter((k) => !FIXES[k]);
  eq('  every one has a FIX mapping', unmapped, []);
  for (const k of ['AVAILABILITY', 'TRUCK', 'CAPACITY_EVIDENCE', 'INCOMPLETE_DAY', 'PAST_TIMES', 'DRIVER_NOT_CERTIFIED']) {
    ok('  ' + k + ' (a send-check stage) has a FIX mapping', !!FIXES[k]);
  }
  eq('TRUCK CAPACITY UNKNOWN → FIX TRUCK on that driver', fixFor('CAPACITY_EVIDENCE', { driver_id: 'drv_x' }),
     { label: 'FIX TRUCK', act: 'fix-truck', id: 'drv_x' });
  eq('CUSTOMER WINDOW CONFLICT → REVIEW ROUTE at that stop', fixFor('TIME_COMMITMENT_CONFLICT', { order_id: 'ord_x' }),
     { label: 'REVIEW ROUTE', act: 'review-stop', id: 'ord_x' });
  eq('LONG-DISTANCE PRICE → FIX PRICE on the long-distance fee sheet', fixFor('LONG_DISTANCE_PRICE_REQUIRED', { order_id: 'ord_x' }),
     { label: 'FIX PRICE', act: 'distance-open', id: 'ord_x' });
  eq('NOT PRICED → FIX PRICE on the order (the money contract on this base)', fixFor('ORDER_NOT_PRICED', { order_id: 'ord_x' }),
     { label: 'FIX PRICE', act: 'order-edit', id: 'ord_x' });
  eq('TIMES ALREADY PASSED → PLAN FROM NOW', fixFor('PAST_TIMES', { driver_id: 'drv_x' }),
     { label: 'PLAN FROM NOW', act: 'send-from-now', id: null });
  eq('CERTIFICATION (stub contract) → OPEN TRAINING for that driver', fixFor('DRIVER_NOT_CERTIFIED', { driver_id: 'drv_x' }),
     { label: 'OPEN TRAINING', act: 'open-training', id: 'drv_x' });
  eq('a code nobody mapped still gets a button (REPLAN), never none', fixFor('SOMETHING_NEW'), { label: 'REPLAN', act: 'send-replan', id: null });
  const acts = [...new Set(Object.values(FIXES).map((f) => f.act))];
  const op = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  const missing = acts.filter((a) => !new RegExp("act === '" + a + "'").test(op));
  eq('every FIX act is handled by the Operator app (no dead-end button)', missing, []);
}

console.log('\n== S6: times already passed, as a pure rule ==');
{
  const a = [{ driver_id: 'd1', driver_name: 'ZZ Wren', starts_at_barn: '8:00 AM', finishes: '12:30 PM',
    load_segments: [{ leaves_barn: '8:40 AM', back_at_barn: '10:05 AM' }, { leaves_barn: '10:40 AM', back_at_barn: '12:20 PM' }],
    stops: [{ order_id: 'o1', planned_arrival_min: 9 * 60 }, { order_id: 'o2', planned_arrival_min: 11 * 60 }] }];
  const at = (h, m = 0) => h * 60 + m;
  eq('at 7:30 nothing has passed', pastTimes(a, { nowMin: at(7, 30) }), []);
  const p = pastTimes(a, { nowMin: at(10, 20) });
  eq('at 10:20 the start, departure, first stop and return have passed', p.map((x) => [x.count, x.earliest.at, x.latest.at]), [[4, 480, 605]]);
  eq('  within the ten-minute grace the approval allows, 9:55 is not material at 10:04', pastTimes(a, { nowMin: at(10, 4), graceMin: 10 })[0].latest.at, 540);
  eq('a stop already worked is not a past time (it happened): at 11:30 the barn times only', pastTimes(a, { nowMin: at(11, 30), skipOrders: new Set(['o1', 'o2']) })[0].count, 4);
  eq('  while with the stops not yet worked both arrivals count too', pastTimes(a, { nowMin: at(11, 30) })[0].count, 6);
}

const DAY = '2031-05-17', TS = '2031-05-10T12:00:00.000Z';
/* 11:00 AM in Georgia on DAY (EDT, UTC-4). */
const NOON_ISH = Date.parse(DAY + 'T15:00:00Z');
function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_q3', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 150, price: 225 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const driver = (id, name, { truck = true, yes = true } = {}) => {
    ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-01' + id.slice(-2), active: 1, role: 'DRIVER',
      training_status: 'READY', driver_tier: 1, created_at: TS, updated_at: TS });
    if (truck) ins(raw, 'trucks', { id: 't_' + id, driver_id: id, name: 'ZZ pickup ' + id, capacity_juniors: 8,
      capacity_evidence: 'OBSERVED', evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1,
      created_at: TS, updated_at: TS });
    if (yes) ins(raw, 'driver_availability', { id: 'av_' + id, driver_id: id, delivery_date: DAY, response: 'YES',
      requested_start: '08:00', estimated_end: '17:00', created_at: TS, updated_at: TS });
  };
  const order = (id, name, extra = {}) => ins(raw, 'orders', { id, customer_name: name, canonical_key: id,
    phone: '(555) 010-02' + id.slice(-2), address: '12 Invented Hollow Rd, Cumming', amount_due_cents: 29500,
    order_status: 'NEW', requested_date: DAY, pre_cutover: 0, data_mode: 'PRODUCTION',
    package: 'JUNIOR', service: 'STACKED', distance_state: 'LOCAL', created_at: TS, updated_at: TS, ...extra });
  return { raw, db, driver, order };
}

console.log('\n== S4/S2: one validator, several blockers, each with who and FIX (real schema, in memory) ==');
{
  const w = world();
  w.driver('drv_01', 'ZZ Arlo Fenwick');
  w.driver('drv_02', 'ZZ Bram Ostley', { truck: false });
  w.order('ord_01', 'ZZ Cora Pemberly', { time_commitment: 'before 8:30am' });
  w.order('ord_02', 'ZZ Dell Quarrin', { time_commitment: 'before 8:30am' });
  w.order('ord_03', 'ZZ Enid Rowle', { amount_due_cents: 0 });
  w.order('ord_04', 'ZZ Fenn Sallow');
  const assignments = [{ driver_id: 'drv_01', stops: [{ order_id: 'ord_01' }, { order_id: 'ord_02' }, { order_id: 'ord_03' }] },
    { driver_id: 'drv_02', stops: [{ order_id: 'ord_04' }] }];
  const c = await sendCheck(w.db, { date: DAY, assignments, eligible: ['ord_01', 'ord_02', 'ord_03', 'ord_04'], nowMs: Date.parse('2031-05-10T12:00:00Z') });
  const codes = c.blockers.map((b) => b.code);
  ok('the day is not sendable', c.ok === false, codes);
  ok('a driver with no truck is named, with FIX TRUCK for him', c.blockers.some((b) => b.code === 'TRUCK' &&
     b.fix.act === 'fix-truck' && b.fix.id === 'drv_02' && /ZZ Bram Ostley/.test(b.what)), c.blockers);
  ok('a promise the plan cannot keep is named, with REVIEW ROUTE at that stop', c.blockers.some((b) => b.code === 'TIME_COMMITMENT_CONFLICT' &&
     b.fix.act === 'review-stop' && b.fix.id === 'ord_02'), c.blockers);
  ok('an order with no price is named, with FIX PRICE on that order', c.blockers.some((b) => b.code === 'ORDER_NOT_PRICED' &&
     b.fix.act === 'order-edit' && b.fix.id === 'ord_03' && /ZZ Enid Rowle/.test(b.what)), c.blockers);
  ok('every blocker says who acts and has a FIX', c.blockers.every((b) => b.who && b.fix && b.fix.act && b.fix.label), c.blockers);
  eq('the refusal code is the first stage that failed, as the approval always named it', c.refusal, 'CAPACITY_EVIDENCE_MISSING');
  ok('  and the capacity stage alone answers the approval\'s first question the same way',
     (await sendCheck(w.db, { date: DAY, assignments, eligible: [], only: 'CAPACITY' })).blockers.map((b) => b.code).join() === 'TRUCK');
  const left = await sendCheck(w.db, { date: DAY, assignments: [assignments[0]], eligible: ['ord_01', 'ord_02', 'ord_03', 'ord_04'], nowMs: Date.parse('2031-05-10T12:00:00Z') });
  ok('a customer left off every route is named, with OPEN ORDER for that order (INCOMPLETE_DAY)',
     left.blockers.some((b) => b.code === 'INCOMPLETE_DAY' && b.fix.act === 'order-edit' && b.fix.id === 'ord_04'), left.blockers);
}

console.log('\n== S6: on the plan\'s own day, past times block; acknowledging is only for a driver who left ==');
{
  const w = world();
  w.driver('drv_11', 'ZZ Gale Thistlewood');
  w.order('ord_11', 'ZZ Hart Umbry');
  const plan = [{ driver_id: 'drv_11', starts_at_barn: '8:00 AM', finishes: '10:10 AM',
    load_segments: [{ leaves_barn: '8:40 AM', back_at_barn: '10:05 AM' }],
    stops: [{ order_id: 'ord_11', planned_arrival_min: 535, planned_departure_min: 590 }] }];
  const before = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_11'], nowMs: Date.parse(DAY + 'T11:00:00Z') });
  ok('at 7:00 AM that day the plan is sendable', before.ok, before.blockers);
  const late = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_11'], nowMs: NOON_ISH, graceMin: 10 });
  const pb = late.blockers.find((b) => b.code === 'PAST_TIMES');
  ok('at 11:00 AM it is blocked: PAST_TIMES, in plain words: what the plan was made for, its first time, the clock, the exact fix', !!pb &&
     /^This plan was made for this morning \(the first time on it is 8:00 AM\)\. It\u2019s 11:00 AM now, so those times have passed\. Tap PLAN FROM NOW to make a new plan that starts now\.$/.test(pb.what), pb && pb.what);
  ok('  the slim bar line says the same in a few words, and the head names the problem', pb && pb.short === 'Made for this morning. It\u2019s 11:00 AM now.' &&
     pb.title === 'The times on this plan have passed', pb && { short: pb.short, title: pb.title });
  ok('  and no vague wording is left on it ("times already passed", "That time has already passed")', pb && !/already passed|times already/i.test(pb.what + ' ' + pb.short + ' ' + pb.title), pb);
  ok('  with PLAN FROM NOW as its fix', pb && pb.fix.act === 'send-from-now' && pb.fix.label === 'PLAN FROM NOW', pb);
  eq('  the refusal names it', late.refusal, 'PAST_TIMES');
  const futureDay = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_11'], nowMs: Date.parse('2031-05-16T15:00:00Z') });
  ok('the day before, the same clock time does not count (only the plan\'s own day)', futureDay.ok, futureDay.blockers);
  const ack = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_11'], nowMs: NOON_ISH, graceMin: 10, acknowledgePastTimes: true });
  ok('acknowledging is refused when nobody has left the barn (not legitimate)', ack.blockers.some((b) => b.code === 'PAST_TIMES' && b.acknowledgeable === false), ack.blockers);
  ins(w.raw, 'routes', { id: 'rte_11', route_date: DAY, driver_id: 'drv_11', status: 'DRAFT', version: 0, created_at: TS, updated_at: TS });
  ins(w.raw, 'route_departures', { id: 'dep_11', route_id: 'rte_11', driver_id: 'drv_11', delivery_date: DAY,
    departed_at: DAY + 'T12:05:00Z', created_at: TS, updated_at: TS });
  const ack2 = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_11'], nowMs: NOON_ISH, graceMin: 10, acknowledgePastTimes: true });
  ok('once the driver has a recorded barn departure, the owner may acknowledge the times', ack2.ok, ack2.blockers);
  const noAck = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_11'], nowMs: NOON_ISH, graceMin: 10 });
  ok('  but never silently: without the acknowledgement it is still a blocker, marked acknowledgeable',
     noAck.blockers.some((b) => b.code === 'PAST_TIMES' && b.acknowledgeable === true), noAck.blockers);
  const rep = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_11'], source: 'REPAIR', nowMs: NOON_ISH, graceMin: 10 });
  ok('a sent-day REPAIR is not judged here (rolling dispatch plans it from the driver\'s own clock)', !rep.blockers.some((b) => b.code === 'PAST_TIMES'), rep.blockers);
}

console.log('\n== 19: certification is a stubbed contract on this base, and it never blocks (owner 2026-10-17) ==');
{
  const w = world();
  w.driver('drv_21', 'ZZ Ivo Vantrell');
  w.order('ord_21', 'ZZ Jory Wickham');
  const plan = [{ driver_id: 'drv_21', stops: [{ order_id: 'ord_21' }] }];
  const base = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_21'], nowMs: Date.parse('2031-05-10T12:00:00Z') });
  ok('without the certification integration nothing is blocked by it', base.ok, base.blockers);
  const withCert = await sendCheck(w.db, { date: DAY, assignments: plan, eligible: ['ord_21'], nowMs: Date.parse('2031-05-10T12:00:00Z'),
    certification: async (db, { driverIds }) => driverIds.map((id) => ({ driver_id: id })) });
  /* TRAINING NEVER BLOCKS APPROVING A ROUTE ("That clear shouldn't exist"): the hook's answer is a named
     WARNING with OPEN TRAINING for that driver, and the day is still sendable. */
  const cw = (withCert.warnings || []).find((w) => w.kind === 'DRIVER_NOT_CERTIFIED');
  ok('the hook\'s answer is a named warning with OPEN TRAINING for that driver', !!cw && cw.fix.act === 'open-training' &&
     cw.fix.id === 'drv_21' && /ZZ Ivo Vantrell/.test(cw.what), withCert.warnings);
  ok('  and never a blocker: the day is still sendable, with no refusal',
     withCert.ok === true && !withCert.blockers.some((b) => b.code === 'DRIVER_NOT_CERTIFIED') && withCert.refusal === null, withCert.blockers);
}

console.log('\n== S5 and S1 helpers: the ledger and the outcome (in memory) ==');
{
  const w = world();
  const a1 = [{ driver_id: 'd', starts_at_barn: '8:00 AM', stops: [{ order_id: 'o', planned_arrival_min: 535 }] }];
  const a2 = [{ driver_id: 'd', starts_at_barn: '9:00 AM', stops: [{ order_id: 'o', planned_arrival_min: 595 }] }];
  ok('a plan\'s signature moves with its times, not only its order', planSignature(a1) !== planSignature(a2));
  const n1 = await notePlan(w.db, DAY, a1);
  const n1b = await notePlan(w.db, DAY, a1);
  eq('the same plan read twice is the same plan number', [n1.number, n1b.number], [1, 1]);
  await requestReplan(w.db, DAY, { by: 'test' });
  const n2 = await notePlan(w.db, DAY, a1);
  ok('SAVE & RE-PLAN that changes nothing says so: No change, plan 1', n2.last_replan && n2.last_replan.changed === false && n2.number === 1, n2);
  await requestReplan(w.db, DAY, { by: 'test' });
  const n3 = await notePlan(w.db, DAY, a2);
  ok('SAVE & RE-PLAN that changes the plan says Replanned, plan 2, with when', n3.last_replan && n3.last_replan.changed === true &&
     n3.number === 2 && n3.last_replan.plan_number === 2 && !!n3.last_replan.at, n3);
  const n4 = await notePlan(w.db, DAY, a2);
  ok('  and that answer is still there on the next read (durable, not a toast)', n4.last_replan && n4.last_replan.changed === true && n4.number === 2, n4);
  eq('outcome: nothing blocked and nothing sent is READY', (await sendOutcome(w.db, { date: DAY, sent: false, lastCommit: null, check: { ready: true, count: 0 } })).state, 'READY');
  eq('outcome: blocked, never tried, is BLOCKED', (await sendOutcome(w.db, { date: DAY, sent: false, lastCommit: null, check: { ready: false, count: 2 } })).state, 'BLOCKED');
  eq('outcome: sent is SENT with version, time and drivers', await sendOutcome(w.db, { date: DAY, sent: true,
    lastCommit: { plan_version: 3, sent_at: TS, drivers: ['ZZ Arlo'], routes: 1 } }),
    { state: 'SENT', plan_version: 3, sent_at: TS, drivers: ['ZZ Arlo'], routes: 1 });
}

console.log('\n== 20: the test clock does not exist outside a test environment ==');
{
  const ctx = (env) => ({ env, request: new Request('http://x/', { headers: { 'X-HSF-Test-Now': '2031-05-17T15:00:00Z' } }) });
  const real = testNowMs(ctx({}));
  ok('without HSF_TEST_CONTROLS the header is ignored: the real clock', Math.abs(real - Date.now()) < 5000, real);
  eq('with HSF_TEST_CONTROLS=1 (local .dev.vars only) it is honoured', testNowMs(ctx({ HSF_TEST_CONTROLS: '1' })), NOON_ISH);
}

/* ======================================================================== API */
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(API)) {
  console.log('\nNOT RUN — the API tier runs only against a local dev server, never ' + API);
  console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`);
  process.exit(failures ? 1 : 0);
}
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const health = await call('/api/health').catch(() => ({ status: 0 }));
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`);
  process.exit(failures ? 1 : 0);
}
console.log('\n== 20: this tier writes to a local dev server only ==');
ok('the API is a loopback address (' + API + ')', true);
ok('  and it is a test environment (HSF_TEST_CONTROLS on, which production never sets)',
   JSON.stringify(health.data || {}).includes('true') && /test_controls/i.test(JSON.stringify(health.data || {})), health.data);

const stamp = String(Date.now()).slice(-6);
let seq = 0;
const phone = () => '(555) 01' + String((++seq) % 10) + '-' + String(4000 + Number(stamp.slice(-3)) + seq).slice(-4);
const days = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7307, count: 5 });
const [D_CLEAN, D_MONEY, D_REPLAN, D_PAST, D_TRUCK] = days;
const ROAD_60 = { 'X-HSF-Test-Road-Minutes': '60', 'X-HSF-Test-Road-Miles': '45' };
async function crew(day, tag) {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ AST ' + tag + ' Driver ' + stamp,
    phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  const t = await giveTruck(call, id, { capacity_juniors: 8 });
  const y = await call('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00' } });
  return { id, ok: !!id && t && t.status === 200 && y.status === 200 };
}
const order = (day, tag, name, address) => call('/api/operator/orders', { body: { source_type: 'MANUAL',
  submission_id: 'ast-' + tag + name + stamp, customer_name: 'ZZ AST ' + tag + ' ' + name + ' ' + stamp, phone: phone(),
  address, service: 'STACKED', requested_date: day, items: [{ package: 'JUNIOR', quantity: 1 }] } })
  .then((r) => r.data && r.data.order_id);
const plan = async (day, headers = {}) => (await call('/api/operator/plan?date=' + day, { headers })).data || {};
const approve = (day, env, key, extra = {}, headers = {}) => call('/api/operator/plan', { headers, body: { date: day, action: 'APPROVE_ALL',
  plan_id: env.plan_id, server_plan_token: env.server_plan_token, input_hash: env.input_hash,
  plan_fingerprint: env.plan_fingerprint, idempotency_key: key, source: env.source || 'OPTIMIZER',
  assignments: ((env.plan && env.plan.assignments) || []).map((a) => ({ driver_id: a.driver_id,
    stops: a.stops.map((s) => ({ order_id: s.order_id })) })), ...extra } });
const codesOf = (bs) => (bs || []).map((b) => b.code).sort();

console.log('\n== 1: a clean plan is READY before the tap ==');
{
  const c = await crew(D_CLEAN, 'C');
  const o = await order(D_CLEAN, 'C', 'Near', '12 Barn Lane C, Ball Ground, GA 30107');
  ok('fixture: a ready driver and a local delivery', c.ok && !!o, c);
  const env = await plan(D_CLEAN);
  const pfC = ((await call('/api/operator/saturday-preflight?date=' + D_CLEAN)).data || {}).preflight || {};
  ok('TODAY\'s Saturday card agrees: nothing from the approval\'s check blocks it', !(pfC.blockers || []).some((x) => x.code === 'SEND_CHECK') &&
     pfC.send_check && pfC.send_check.ready === true, { state: pfC.state, sc: pfC.send_check, b: pfC.blockers });
  ok('the plan carries send_check, READY, no blockers', env.send_check && env.send_check.ready === true &&
     env.send_check.state === 'READY' && env.send_check.count === 0, env.send_check);
  eq('  send_outcome READY', env.send_outcome && env.send_outcome.state, 'READY');
  ok('  plan_ledger numbers the plan and says when it was worked out', env.plan_ledger && env.plan_ledger.number >= 1 &&
     !!env.plan_ledger.worked_out_at, env.plan_ledger);
  const r = await approve(D_CLEAN, env, 'ast-clean-' + stamp);
  ok('and the server agrees: the same plan sends', r.status === 200 && r.data.plan_version === 1, r.data);
}

console.log('\n== 2/3/18: a money blocker is shown before the tap, and the same blocker stops the send ==');
let keyM = 'ast-money-' + stamp, farId = null;
{
  const c = await crew(D_MONEY, 'M');
  farId = await order(D_MONEY, 'M', 'Far', '400 Far Ridge Rd M, Blairsville, GA 30512');
  const q = await call('/api/operator/distance', { body: { order_id: farId }, headers: ROAD_60 });
  ok('fixture: a far delivery waiting on its long-distance price', c.ok && q.status === 200 &&
     q.data && q.data.state === 'AWAITING_DISTANCE_FEE_APPROVAL', q.data);
  const env = await plan(D_MONEY);
  const b = (env.send_check && env.send_check.blockers || []).find((x) => x.code === 'LONG_DISTANCE_PRICE_REQUIRED');
  ok('2: before any tap the plan says BLOCKED, naming the price', env.send_check && env.send_check.ready === false && !!b, env.send_check);
  ok('18: its FIX is FIX PRICE on the long-distance fee sheet for that order (the canonical money door on this base)',
     b && b.fix && b.fix.label === 'FIX PRICE' && b.fix.act === 'distance-open' && b.fix.id === farId, b);
  ok('  and it says who acts', b && b.who === 'You', b);
  eq('  send_outcome BLOCKED (nobody tried yet)', env.send_outcome && env.send_outcome.state, 'BLOCKED');
  const r = await approve(D_MONEY, env, keyM);
  ok('3: the approval refuses it', r.status === 400 && r.data && r.data.error && r.data.error.refusal === 'PREFLIGHT_FAILED', r.data);
  eq('  with exactly the blockers the screen already showed (one contract)', codesOf(r.data.error.blockers), codesOf(env.send_check.blockers));
  eq('  and the same words', (r.data.error.blockers || []).map((x) => x.what).sort(), env.send_check.blockers.map((x) => x.what).sort());
  const after = await plan(D_MONEY);
  ok('11: refused is never SENT: outcome NOT_SENT, with when it was tried', after.send_outcome && after.send_outcome.state === 'NOT_SENT' &&
     !!after.send_outcome.tried_at, after.send_outcome);
  ok('  day_approved false and no committed commit', after.day_approved === false && after.last_commit === null, { a: after.day_approved, l: after.last_commit });
  const again = await approve(D_MONEY, after, keyM);
  ok('7 (server): the same key is checked again, never replayed: a new attempt of the key, refused afresh',
     again.status === 400 && again.data.error.attempt_key === keyM + '~1' && !again.data.error.replayed, again.data.error);
}

console.log('\n== 5/6/7/8/10: fix it, the refusal is gone, the retry sends, SENT stays ==');
{
  const fix = await call('/api/operator/distance', { body: { order_id: farId, answer: 'ACCEPTED' } });
  ok('5: the price is recorded through the long-distance fee door', fix.status === 200, fix.data);
  const env = await plan(D_MONEY);
  ok('7: after the fix the old refusal does not come back: READY', env.send_check && env.send_check.ready === true &&
     env.send_outcome && env.send_outcome.state === 'READY', { c: env.send_check, o: env.send_outcome });
  const env2 = await plan(D_MONEY);
  eq('  a second read (a refresh) agrees', env2.send_outcome && env2.send_outcome.state, 'READY');
  const r = await approve(D_MONEY, env2, keyM);
  ok('6: the retry with the very same key sends (re-checked, not replayed)', r.status === 200 && r.data.plan_version === 1 &&
     r.data.idempotency_key === keyM + '~2', r.data);
  const sent = await plan(D_MONEY);
  ok('8/10: reopening reads SENT from the server: version, when, which drivers', sent.source === 'COMMITTED' &&
     sent.send_outcome && sent.send_outcome.state === 'SENT' && sent.send_outcome.plan_version === 1 &&
     !!sent.send_outcome.sent_at && (sent.send_outcome.drivers || []).some((n) => /ZZ AST M Driver/.test(n)), sent.send_outcome);
  ok('  last_commit carries the same (sent_at, drivers)', sent.last_commit && sent.last_commit.sent_at === sent.send_outcome.sent_at &&
     (sent.last_commit.drivers || []).length === 1, sent.last_commit);
  const rep = await approve(D_MONEY, env2, keyM);
  ok('a lost answer tapped again replays the success: no second version', rep.status === 200 && rep.data.replayed === true &&
     rep.data.plan_version === 1, rep.data);
  eq('  still version 1', (await plan(D_MONEY)).last_commit.plan_version, 1);
}

console.log('\n== 12/13: SAVE AND REPLAN says what it did, and keeps saying it ==');
{
  const c = await crew(D_REPLAN, 'R');
  const o = await order(D_REPLAN, 'R', 'Near', '12 Barn Lane R, Ball Ground, GA 30107');
  ok('fixture', c.ok && !!o);
  const e0 = await plan(D_REPLAN);
  const n0 = e0.plan_ledger && e0.plan_ledger.number;
  const s0 = await call('/api/operator/crew-intent', { body: { date: D_REPLAN, mode: 'DEFAULT', owner_out_by: null } });
  ok('SAVE & RE-PLAN with nothing changed is accepted', s0.status === 200, s0.data);
  const e1 = await plan(D_REPLAN);
  ok('13: a no-op replan says No change, same plan number', e1.plan_ledger && e1.plan_ledger.last_replan &&
     e1.plan_ledger.last_replan.changed === false && e1.plan_ledger.number === n0, e1.plan_ledger);
  const s1 = await call('/api/operator/crew-intent', { body: { date: D_REPLAN, mode: 'DEFAULT', starts_from: '10:00' } });
  ok('SAVE & RE-PLAN with the crew starting at 10:00', s1.status === 200 && s1.data.intent.starts_from === '10:00', s1.data);
  const e2 = await plan(D_REPLAN);
  ok('12: it says Replanned, with the time and the new plan number', e2.plan_ledger && e2.plan_ledger.last_replan &&
     e2.plan_ledger.last_replan.changed === true && e2.plan_ledger.number === n0 + 1 &&
     e2.plan_ledger.last_replan.plan_number === n0 + 1 && !!e2.plan_ledger.last_replan.at, e2.plan_ledger);
  ok('  and the plan really moved: nobody starts before 10:00', (e2.plan.assignments || []).every((a) => /^(10|11|12|1|2|3|4):/.test(a.starts_at_barn || '')),
     e2.plan.assignments.map((a) => a.starts_at_barn));
  const e3 = await plan(D_REPLAN);
  ok('  a reload says the same (durable)', e3.plan_ledger && e3.plan_ledger.last_replan && e3.plan_ledger.last_replan.changed === true &&
     e3.plan_ledger.number === n0 + 1, e3.plan_ledger);
}

console.log('\n== 14/15: a same-day plan with times behind the clock is flagged; planned from now, it sends ==');
{
  const c = await crew(D_PAST, 'P');
  const o = await order(D_PAST, 'P', 'Near', '12 Barn Lane P, Ball Ground, GA 30107');
  ok('fixture', c.ok && !!o);
  /* 11:00 AM in Georgia on the fixture day, through the local test clock. */
  const offset = (new Date(D_PAST + 'T12:00:00Z').toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit' }));
  const utcHour = 11 + (12 - Number(offset));
  const NOW = { 'X-HSF-Test-Now': D_PAST + 'T' + String(utcHour).padStart(2, '0') + ':00:00Z' };
  const env = await plan(D_PAST, NOW);
  const b = (env.send_check && env.send_check.blockers || []).find((x) => x.code === 'PAST_TIMES');
  ok('14: at 11:00 AM on the day, an 8:00 plan is flagged before the tap: PAST_TIMES', !!b && /It\u2019s 11:00 AM now/.test(b.what) && /Tap PLAN FROM NOW/.test(b.what), env.send_check);
  ok('  with PLAN FROM NOW', b && b.fix.act === 'send-from-now', b);
  const today = await call('/api/operator/saturday-preflight?date=' + D_PAST, { headers: NOW });
  const tpf = today.data && today.data.preflight;
  ok('S4 on TODAY: the Saturday card no longer says "approve and send it" about this plan: BLOCKED, the approval\'s own blocker',
     tpf && tpf.state === 'BLOCKED' && (tpf.blockers || []).some((x) => x.code === 'SEND_CHECK' && x.kind === 'PAST_TIMES'), tpf);
  ok('  its button opens the day\'s review, where PLAN FROM NOW is', tpf && tpf.primary_action && tpf.primary_action.act === 'go-review' &&
     tpf.primary_action.date === D_PAST, tpf && tpf.primary_action);
  const r = await approve(D_PAST, env, 'ast-past-' + stamp, {}, NOW);
  ok('  and the send refuses it (never silently sends a stale schedule)', r.status === 400 && r.data.error.refusal === 'PAST_TIMES', r.data);
  ok('  in plain words naming the fix: PLAN FROM NOW, not "times already past"', /Tap PLAN FROM NOW to make a new plan that starts now/.test(String(r.data.error.message || '')) &&
     !/already passed|times already/i.test(String(r.data.error.message || '')) && !/\u2014/.test(String(r.data.error.message || '')), r.data.error.message);
  ok('  and the readiness card on TODAY says the same thing with the button it really has (open the plan)', tpf && (tpf.blockers || []).some((x) => x.kind === 'PAST_TIMES' &&
     /Open the plan, then tap PLAN FROM NOW/.test(x.says || '') && /It\u2019s 11:00 AM now/.test(x.says || '')), tpf && tpf.blockers);
  const ackd = await approve(D_PAST, env, 'ast-past-' + stamp, { acknowledge_past_times: true }, NOW);
  ok('  acknowledging is refused: nobody has left the barn', ackd.status === 400 && ackd.data.error.refusal === 'PAST_TIMES', ackd.data);
  const pf = await call('/api/operator/crew-intent', { headers: NOW, body: { date: D_PAST, mode: 'DEFAULT', starts_from: 'NOW' } });
  eq('PLAN FROM NOW is resolved by the server clock: ten minutes on, to the next five', pf.data && pf.data.intent && pf.data.intent.starts_from, '11:10');
  const env2 = await plan(D_PAST, NOW);
  ok('15: the replanned day starts at 11:10 and is READY', env2.send_check && env2.send_check.ready === true &&
     (env2.plan.assignments || []).every((a) => a.starts_at_barn === '11:10 AM'), { c: env2.send_check, s: env2.plan.assignments.map((a) => a.starts_at_barn) });
  ok('  and the ledger says it replanned', env2.plan_ledger && env2.plan_ledger.last_replan && env2.plan_ledger.last_replan.changed === true &&
     env2.plan_ledger.last_replan.what === 'PLAN_FROM_NOW', env2.plan_ledger);
  const r2 = await approve(D_PAST, env2, 'ast-past-' + stamp, {}, NOW);
  ok('  the send goes through', r2.status === 200 && r2.data.plan_version === 1, r2.data);
}

console.log('\n== 4 (API half): a truck that turns UNKNOWN between the screen and the tap is refused with FIX TRUCK ==');
{
  const c = await crew(D_TRUCK, 'T');
  const o = await order(D_TRUCK, 'T', 'Near', '12 Barn Lane T, Ball Ground, GA 30107');
  const env = await plan(D_TRUCK);
  ok('fixture: READY before', c.ok && !!o && env.send_check && env.send_check.ready, env.send_check);
  const t = await giveTruck(call, c.id, { capacity_evidence: 'UNKNOWN', capacity_juniors: null, evidence_note: 'Test fixture: size unknown.' });
  ok('fixture: the truck is now UNKNOWN', t && t.status === 200, t && t.data);
  const r = await approve(D_TRUCK, env, 'ast-truck-' + stamp);
  const b = r.data && r.data.error && (r.data.error.blockers || []).find((x) => x.driver_id === c.id);
  ok('refused CAPACITY_EVIDENCE_MISSING, as it always was', r.status === 400 && r.data.error.refusal === 'CAPACITY_EVIDENCE_MISSING', r.data);
  ok('  now with the blocker and FIX TRUCK for that driver', b && b.fix && b.fix.act === 'fix-truck' && b.fix.id === c.id &&
     b.fix.label === 'FIX TRUCK', r.data && r.data.error && r.data.error.blockers);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
