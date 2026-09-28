/* OS1 REVIEW B2, END TO END — A HELD REVIEW CANNOT BE BYPASSED BY THE NEXT AUTOMATIC RUN (2026-09-27).
 *
 * The attack, through the same automatic path that got around the hold in the integration build:
 *
 *   1. A driver with a truck and three deliveries on a sent day.
 *   2. The driver's hours change (he must be done by 9:45, hard): DRIVER_HOURS_CHANGED, a review
 *      trigger. The repair is worked out at once and waits for Lyle (NEEDS_APPROVAL). (A pin was the
 *      first choice; a PIN_CHANGED repair settles NO_CHANGE because the repair engines do not read
 *      pins. See step 2.)
 *   3. The driver then reports an arrival far enough off the sent schedule to be a material
 *      deviation (a real ARRIVED event through /api/driver/events), so events.js starts a
 *      DRIVER_DEVIATION repair. Before OS1 review B2 that run got a same-driver reorder and
 *      AUTO_APPLIED it, re-sending the day while the hours change sat unreviewed: the day the
 *      owner said must wait for REVIEW REPAIR changed on the driver's phone with nobody looking.
 *   4. It must now wait: NEEDS_APPROVAL with REVIEW_HELD (or NO_CHANGE), the route version and stop
 *      order untouched, and one repair card on TODAY for the day.
 *   2b. A later automatic run that changes nothing (NO_CHANGE) does not close the held card: exactly
 *      one card, naming the held change, while the hold is in force (one resolution state).
 *   5. Again after the 30 s coalescing window: still held.
 *   6. Lyle sends the repair the way the REVIEW REPAIR screen does (GET ?replan=1, POST APPROVE_ALL
 *      as REPAIR). The route is what he reviewed, and a later automatic run is no longer held.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/review-hold-bypass.test.mjs
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';
import { businessDate, businessMinutes } from '../../functions/_lib/business-date.mjs';
import { reviewHeldOpen } from '../../functions/_lib/route-repair-auto.mjs';

/* The local database, read-only, so the release condition can be asked exactly as considerRepair
   asks it (reviewHeldOpen) over the rows the real runs wrote. */
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sqliteD1 = {
  prepare: (sql) => { const make = (args) => ({ bind: (...a) => make(a),
    all: async () => ({ results: rows(sql, args) }), first: async () => rows(sql, args)[0] || null }); return make([]); }
};
function rows(sql, args) {
  let i = 0;
  const q = sql.replace(/\?/g, () => { const v = args[i++]; return v === null || v === undefined ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'"; });
  const out = execFileSync('sqlite3', ['-json', DB, q], { encoding: 'utf8' }).trim();
  return out ? JSON.parse(out) : [];
}

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`);
  process.exit(0);
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9419, count: 1 });
let seq = 0;
const phone = () => '(555) 06' + String((++seq) % 10) + '-' + tail;

const attemptsFor = async () => {
  const r = await call('/api/operator/export?entity=repair_attempts');
  return ((r.data && r.data.rows) || []).filter((x) => x.delivery_date === DAY);
};
/* The repair runs after the response (waitUntil). This polls for a NEW row of that trigger to
   reach a verdict; it is not a wider timeout on anything the product does. */
async function settledAfter(trigger, seen) {
  for (let i = 0; i < 90; i++) {
    const mine = (await attemptsFor()).filter((x) => x.trigger_kind === trigger && !seen.has(x.id) && x.verdict !== 'RUNNING');
    if (mine.length) return mine[mine.length - 1];
    await pause(500);
  }
  return null;
}
const reasonsOf = (a) => { try { return JSON.parse(a.reasons_json || '[]') || []; } catch { return []; } };
const seenIds = async () => new Set((await attemptsFor()).map((x) => x.id));

/* ---- 1. one driver, a truck, three deliveries, sent ---- */
const made = await call('/api/operator/drivers', { body: { display_name: 'ZZ Holdfast Driver ' + stamp, phone: phone(),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverId = made.data.driver_id, token = made.data.device_token;
await giveTruck(call, driverId, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES',
  requested_start: '08:00', estimated_end: '18:00' } });
const orderIds = [];
for (const label of ['A', 'B', 'C']) {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'hold-' + stamp + '-' + label,
    customer_name: 'ZZ Hold' + label + ' Wexmoor ' + stamp, phone: phone(),
    address: (10 + orderIds.length * 7) + ' Holdfast Ln ' + label + ' ' + stamp, service: 'STACKED', requested_date: DAY,
    time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  orderIds.push(o.data && o.data.order_id);
}
ok('three deliveries on the day', orderIds.every(Boolean), orderIds);
const offered = await call('/api/operator/plan?date=' + DAY);
const sent = offered.data && offered.data.plan ? await call('/api/operator/plan', { body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'hold-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } }) : null;
ok('the day is sent', sent && sent.status === 200, sent && sent.data);
const routeNow = async () => {
  const r = (await call('/api/driver/route/current?date=' + DAY, { token })).data || {};
  const stops = (r.stops || []).slice().sort((a, b) => a.stop_sequence - b.stop_sequence);
  return { version: r.route && r.route.version, order: stops.map((s) => s.order_id), stops };
};
const r0 = await routeNow();
eq('one route with all three deliveries', r0.order.length, 3);
console.log('   sent order: ' + r0.order.join(', ') + '  version ' + r0.version);
const last = r0.order[2];

/* An arrival, as the phone sends it: a real event, the phone's own clock, on the route's day, far
   enough from the stop's planned arrival to be a material deviation (REPAIR_POLICY.DEVIATION_MIN). */
const instantAt = (minuteOfDay) => {
  const noon = Date.parse(DAY + 'T16:00:00Z');
  const t = new Date(noon + (minuteOfDay - businessMinutes(new Date(noon))) * 60000);
  return businessDate(t) === DAY ? t.toISOString() : null;
};
const arrive = async (stop, minuteOfDay) => call('/api/driver/events', { token, body: { events: [{
  event_id: randomUUID(), route_stop_id: stop.stop_id, event_type: 'ARRIVED', payload: {},
  client_created_at: instantAt(minuteOfDay) }] } });

/* ---- 2. a review trigger, held open: the driver's hours change (DRIVER_HOURS_CHANGED) ----
   A pin was the first choice here, and it cannot be used: a PIN_CHANGED repair on a sent day
   settles NO_CHANGE, because neither repair engine (rolling-dispatch, repair-plan) reads the
   owner's pins, so the repair Lyle would review never contains the pin. (Reported as its own
   finding.) An hours change is the same class of trigger (REVIEW_TRIGGERS) and its repair does
   change the day: the driver must now be done by 9:45, hard, and the sent route runs past it. */
let seen = await seenIds();
const hours = await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES',
  requested_start: '08:00', must_be_done_by: '09:45', note: 'Has to leave by 9:45' } });
ok('the driver\'s hours change: he must be done by 9:45', hours.status === 200, hours.data);
const heldRun = await settledAfter('DRIVER_HOURS_CHANGED', seen);
ok('DRIVER_HOURS_CHANGED is worked out at once', !!heldRun, await attemptsFor());
eq('  and waits for Lyle (a review trigger, never applied by itself)', heldRun && heldRun.verdict, 'NEEDS_APPROVAL');
console.log('   held review: DRIVER_HOURS_CHANGED ' + (heldRun && heldRun.verdict) + '  reasons: ' +
  JSON.stringify(heldRun ? reasonsOf(heldRun).map((r) => r.kind) : null));
const r1 = await routeNow();
eq('  the driver\'s route is untouched', [r1.version, r1.order], [r0.version, r0.order]);

/* ---- 2b. a later automatic run that changes nothing does not close the held card ----
   The driver arrives at his FIRST stop an hour behind plan: a material deviation, so events.js starts
   DRIVER_DEVIATION, and with nothing to insert and nothing to reorder it settles NO_CHANGE. That run
   is now the day's newest attempt. The card used to follow the newest attempt, so it vanished while
   reviewHeldOpen still blocked every automatic apply: two answers to one question. */
const repairCards = async () => (((await call('/api/operator/today?date=' + DAY)).data || {}).needs_you || [])
  .filter((n) => n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === DAY);
eq('the held hours review is one live card', (await repairCards()).length, 1);
seen = await seenIds();
const firstStop = r0.stops[0];
const evFirst = await arrive(firstStop, Number(firstStop.planned_arrival_min) + 60);
ok('the driver reaches his first stop an hour behind plan', evFirst.status === 200 && evFirst.data && evFirst.data.accepted === 1, evFirst.data);
const quietRun = await settledAfter('DRIVER_DEVIATION', seen);
eq('  the automatic repair runs and changes nothing (NO_CHANGE)', quietRun && quietRun.verdict, 'NO_CHANGE');
const newest = (await attemptsFor()).filter((x) => x.verdict !== 'COALESCED').sort((a, b) => a.started_at < b.started_at ? -1 : 1).pop();
eq('  and it is now the day\'s newest attempt', newest && newest.id, quietRun && quietRun.id);
const stillHeld = await repairCards();
eq('the held REVIEW REPAIR is still exactly one live card', stillHeld.length, 1);
ok('  naming the held change (the hours), not the run that changed nothing',
   !!stillHeld[0] && /a driver\u2019s hours changed/.test(stillHeld[0].detail || ''), stillHeld[0] && stillHeld[0].detail);
ok('  and the hold agrees (reviewHeldOpen names the same review)',
   !!DB && ((await reviewHeldOpen(sqliteD1, DAY)) || {}).trigger_kind === 'DRIVER_HOURS_CHANGED');
await pause(31000);   // past the coalescing window, so the next arrival is its own run

/* ---- 3. the automatic path: a material deviation, through /api/driver/events ---- */
const lastStop = r0.stops.find((s) => s.order_id === last);
const firstPlanned = Number(r0.stops[0].planned_arrival_min);
console.log('   trigger path: ARRIVED via /api/driver/events at the LAST stop, at the first stop\'s planned time ' +
  '(' + firstPlanned + ' min), ' + (Number(lastStop.planned_arrival_min) - firstPlanned) + ' min ahead of its own plan');
ok('the arrival time is on the route\'s own day in Georgia', !!instantAt(firstPlanned), instantAt(firstPlanned));
seen = await seenIds();
const ev = await arrive(lastStop, firstPlanned);
ok('the driver\'s arrival is recorded', ev.status === 200 && ev.data && ev.data.accepted === 1, ev.data);
const devRun = await settledAfter('DRIVER_DEVIATION', seen);
ok('the deviation starts the automatic repair (DRIVER_DEVIATION)', !!devRun, await attemptsFor());
console.log('   DRIVER_DEVIATION verdict: ' + (devRun && devRun.verdict) + '  reasons: ' +
  JSON.stringify(devRun ? reasonsOf(devRun).map((r) => r.kind) : null));

/* ---- 4. it does not apply by itself ---- */
ok('the later automatic run is NOT AUTO_APPLIED', devRun && devRun.verdict !== 'AUTO_APPLIED', devRun);
ok('  it is NEEDS_APPROVAL naming the held review (REVIEW_HELD), or NO_CHANGE',
   devRun && (devRun.verdict === 'NO_CHANGE' ||
     (devRun.verdict === 'NEEDS_APPROVAL' && reasonsOf(devRun).some((r) => r.kind === 'REVIEW_HELD'))),
   devRun && { verdict: devRun.verdict, reasons: reasonsOf(devRun) });
const r2 = await routeNow();
eq('the driver\'s route version and stop order are unchanged', [r2.version, r2.order], [r0.version, r0.order]);
const today = await call('/api/operator/today?date=' + DAY);
const cards = ((today.data && today.data.needs_you) || []).filter((n) =>
  n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === DAY);
eq('TODAY shows exactly one repair card for the day', cards.length, 1);
ok('  and the day is held (reviewHeldOpen, over the real rows) by the hours review',
   !!DB && ((await reviewHeldOpen(sqliteD1, DAY)) || {}).trigger_kind === 'DRIVER_HOURS_CHANGED', DB ? await reviewHeldOpen(sqliteD1, DAY) : 'no local db');

/* ---- 5. again, after the coalescing window ---- */
await pause(31000);
seen = await seenIds();
const ev2 = await arrive(r0.stops.find((s) => s.order_id !== last), firstPlanned + 200);
ok('a second material arrival is recorded', ev2.status === 200 && ev2.data && ev2.data.accepted === 1, ev2.data);
const devRun2 = await settledAfter('DRIVER_DEVIATION', seen);
ok('after the 30 s window a second automatic run happens', !!devRun2, await attemptsFor());
ok('  and it still does not apply', devRun2 && devRun2.verdict !== 'AUTO_APPLIED', devRun2 && { verdict: devRun2.verdict, reasons: reasonsOf(devRun2) });
const r3 = await routeNow();
eq('  the route is still the one that was sent', [r3.version, r3.order], [r0.version, r0.order]);

/* ---- 6. Lyle sends the repair, as REVIEW REPAIR does ---- */
const env = await call('/api/operator/plan?date=' + DAY + '&replan=1');
ok('the repair is ready for Lyle', env.status === 200 && env.data && env.data.plan, env.data && (env.data.reason || env.data.source));
const approved = env.data && env.data.plan ? await call('/api/operator/plan', { body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: env.data.plan_id, server_plan_token: env.data.server_plan_token,
  input_hash: env.data.input_hash, plan_fingerprint: env.data.plan_fingerprint, source: env.data.source || 'REPAIR',
  idempotency_key: 'hold-repair-' + stamp, assignments: env.data.plan.assignments || [] } }) : null;
ok('Lyle approves it', approved && approved.status === 200, approved && approved.data);
const r4 = await routeNow();
const reviewedOrder = ((env.data && env.data.plan && env.data.plan.assignments) || [])
  .filter((a) => a.driver_id === driverId).flatMap((a) => (a.stops || []).map((x) => x.order_id));
eq('the route is now exactly what Lyle reviewed', r4.order, reviewedOrder);
ok('  as a new version', Number(r4.version) > Number(r0.version), [r0.version, r4.version]);

ok('after the send, nothing is held for the day (reviewHeldOpen, over the real rows)',
   !!DB && (await reviewHeldOpen(sqliteD1, DAY)) === null, DB ? await reviewHeldOpen(sqliteD1, DAY) : 'no local db');
const todayAfter = await call('/api/operator/today?date=' + DAY);
eq('  and TODAY has no repair card for the day any more', ((todayAfter.data && todayAfter.data.needs_you) || []).filter((n) =>
  n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === DAY).length, 0);

/* A later automatic run, after the send. Not an arrival this time: the reviewed repair was built
   by the rolling engine, which commits no planned arrival times, so there is no schedule left to
   deviate from (deviationFromPlan answers null). A customer's window moving is the same automatic
   path (repairInBackground, WINDOW_CHANGED, a trigger that may apply by itself). */
seen = await seenIds();
const pendingOrder = r4.stops.find((x) => String(x.status || '').toUpperCase() === 'PENDING' && x.order_id !== last) || r4.stops[r4.stops.length - 1];
const moved = await call('/api/operator/orders/' + pendingOrder.order_id, { method: 'PATCH',
  body: { time_window: '8:30am-6:00pm' } });
ok('a customer\'s window moves after the send', moved.status === 200, moved.data);
const later = await settledAfter('WINDOW_CHANGED', seen);
ok('the later automatic run happens (WINDOW_CHANGED)', !!later, await attemptsFor());
ok('  and is no longer held: the send released it (no REVIEW_HELD)',
   later && !reasonsOf(later).some((r) => r.kind === 'REVIEW_HELD'), later && { verdict: later.verdict, reasons: reasonsOf(later) });
console.log('   after the send, WINDOW_CHANGED verdict: ' + (later && later.verdict));

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
