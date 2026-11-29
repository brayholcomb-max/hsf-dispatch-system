/* A DRIVER WITH TWO WINDOWS IS PLANNED IN BOTH, AND NEVER IN THE GAP (schedule-calendar-1, owner 2026-10-22).
 *
 * Owner: "Try to improve the thing you were saying with Warrick" (the planner used only a driver's first window). A
 * driver who can work 8 to 12 and again from 2:30 ("tryouts in between") is planned as ONE driver with two parts:
 *
 *   the planner puts stops in both windows and none in the break;
 *   the plan is one assignment with two parts, the second part's first load says "break until 2:30";
 *   paid time is the two parts' own (the break is never paid planning time);
 *   approval freezes both parts and the break, and no load spans it (the truck is home before the break);
 *   the driver's phone is handed the break with the load he comes back for;
 *   the sent day reads as fine (no "past his hard end" repair for the second part);
 *   a one-window driver plans exactly as before (no parts).
 *
 * Synthetic data only, on a Saturday proved empty. Runs against a local dev server. */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method, body, token } = {}) {
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { ...(token === null ? {} : { Authorization: 'Bearer ' + (token || OP) }), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await res.json(); } catch { j = null; }
  return { status: res.status, data: j && j.data && typeof j.data === 'object' && !Array.isArray(j.data) ? { ...j, ...j.data } : j };
}
if ((await req('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('No dev server on ' + API + ' - this suite needs one.'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 7207, count: 1 });
const tail = String(Date.now()).slice(-4);
const hh = (t) => { const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim()); if (!m) return null;
  return (Number(m[1]) % 12 + (/PM/i.test(m[3]) ? 12 : 0)) * 60 + Number(m[2]); };

console.log('\n== ' + DAY + ': one driver, 7:30 to 12 and again from 2:30 ==');
const d = await req('/api/operator/drivers', { body: { display_name: 'ZZ Twowin Warrick ' + tail, phone: '(555) 016-' + tail,
  training_status: 'READY', driver_tier: 1 } });
const W = d.data && d.data.driver_id;
await req('/api/operator/trucks', { body: { driver_id: W, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'two-window-plan fixture. Not a real measurement.' } });
const av = await req('/api/operator/availability', { body: { date: DAY, driver_id: W, response: 'YES', requested_start: '07:30',
  must_be_done_by: '12:00', second_start: '14:30', second_end: '19:00' } });
eq('his answer with two windows is recorded', av.status, 200);
const ORD = [];
for (let k = 0; k < 4; k++) {
  /* Two customers were promised the afternoon, so the second window has work only it can do. */
  const promise = k >= 2 ? { time_commitment: '3:00pm-6:00pm' } : {};
  const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'twowin-' + tail + '-' + k,
    customer_name: 'ZZ Twowin Cust' + k + ' ' + tail, phone: '(555) 015-' + String(Number(tail) + k).padStart(4, '0').slice(-4),
    address: (500 + k) + ' Invented Break Ln, Cumming, GA 30040', service: 'STACKED', requested_date: DAY, planned_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }], ...promise } });
  ORD.push(o.data && o.data.order_id);
}
ok('four orders, two promised 3 to 6 PM', ORD.every(Boolean), ORD);

const offered = await req('/api/operator/plan?date=' + DAY);
const P = (offered.data && offered.data.plan) || {};
const mine = (P.assignments || []).filter((a) => a.driver_id === W);
eq('ONE assignment for him, under his own id (no second "driver")', [mine.length, (P.assignments || []).every((a) => !/#p2/.test(a.driver_id))], [1, true]);
const A = mine[0] || {};
const stops = A.stops || [];
eq('every order is planned', [stops.length, (P.unassigned || []).length], [4, 0]);
const gapBad = stops.filter((s) => (s.planned_departure_min ?? s.planned_arrival_min) > 12 * 60 && s.planned_arrival_min < 14 * 60 + 30);
eq('no stop in the break (12:00 to 2:30)', gapBad.map((s) => [s.customer_name, s.planned_arrival_min, s.planned_departure_min]), []);
const am = stops.filter((s) => s.planned_departure_min <= 12 * 60), pm = stops.filter((s) => s.planned_arrival_min >= 14 * 60 + 30);
ok('stops in BOTH windows', am.length >= 1 && pm.length >= 1 && am.length + pm.length === 4, stops.map((s) => [s.planned_arrival_min, s.planned_departure_min]));
ok('  the promised afternoon customers are in the second window', stops.filter((s) => /3:00pm/.test(s.time_commitment || ''))
  .every((s) => s.planned_arrival_min >= 15 * 60 && s.planned_departure_min <= 18 * 60), stops.map((s) => [s.time_commitment, s.planned_arrival_min]));
eq('two parts', (A.parts || []).map((p) => p.part), [1, 2]);
const [p1, p2] = A.parts || [{}, {}];
ok('  the first is back by 12:00, the second leaves the barn at or after 2:30', hh(p1.finishes) <= 12 * 60 && hh(p2.starts_at_barn) >= 14 * 60 + 30, [p1, p2]);
eq('  the parts split the stops in order', [p1.first_stop, p2.first_stop, p1.stops + p2.stops], [1, am.length + 1, 4]);
ok('paid time is the two parts\' own: the break is not paid', Number.isFinite(A.paid_minutes) && A.paid_minutes === p1.paid_minutes + p2.paid_minutes &&
  A.paid_minutes < hh(A.finishes) - hh(A.starts_at_barn), [A.paid_minutes, p1.paid_minutes, p2.paid_minutes, A.starts_at_barn, A.finishes]);
const segs = A.load_segments || [];
const firstP2 = segs.find((s) => s.part === 2);
ok('the second part\'s first load is a return to the barn after the break, and says until when', !!firstP2 && firstP2.is_reload &&
  hh(firstP2.break_until) >= 14 * 60 + 30 && firstP2.segment === segs.filter((s) => s.part === 1).length + 1, segs.map((s) => [s.segment, s.part, s.break_until]));
ok('  stops continue the load numbering across the break', pm.every((s) => s.load_index > Math.max(...am.map((x) => x.load_index))),
  stops.map((s) => [s.stop_sequence, s.load_index]));

console.log('\n== approval freezes both parts ==');
const sent = await req('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'twowin-' + tail, objective: P.objective, engine: P.engine,
  assignments: P.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved and sent', sent.status, 200);
const sch = await req('/api/operator/schedule?from=' + DAY + '&days=1');
const lane = (((sch.data.schedule || [])[0] || {}).calendar || { lanes: [] }).lanes.find((l) => l.driver_id === W) || {};
const rt = lane.route || {};
eq('the sent route keeps both parts and the break, as planned', [rt.kind, (rt.parts || []).length, rt.break && rt.break.until_min >= 14 * 60 + 30,
  rt.break && rt.break.from_min <= 12 * 60], ['SENT', 2, true, true]);
const frozen = (rt.stops || []);
eq('  every stop at its planned time, the same as the plan', frozen.map((s) => [s.order_id, s.start_min]), stops.map((s) => [s.order_id, s.planned_arrival_min]));
const amLoads = new Set(frozen.filter((s) => s.part === 1).map((s) => s.load)), pmLoads = new Set(frozen.filter((s) => s.part === 2).map((s) => s.load));
ok('  and no load spans the break: the truck is home before it', [...amLoads].every((l) => !pmLoads.has(l)), [[...amLoads], [...pmLoads]]);
const day = (sch.data.schedule || [])[0] || {};
ok('the sent day reads as fine: no "past his hard end" for the second part', !((day.calendar || {}).problems || []).length, (day.calendar || {}).problems);
const routes = await req('/api/operator/routes?date=' + DAY);
const myRoute = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === W) || {};
let plan = null; try { plan = JSON.parse(myRoute.planned_schedule_json || 'null'); } catch { plan = null; }
ok('the route froze the parts and the break with the load he comes back for', !!plan && Array.isArray(plan.parts) && plan.parts.length === 2 &&
  Array.isArray(plan.breaks) && plan.breaks[0].until === p2.starts_at_barn && Number.isInteger(plan.breaks[0].before_load) &&
  plan.breaks[0].before_load === Math.min(...pmLoads), plan && [plan.parts, plan.breaks]);

console.log('\n== the driver\'s phone ==');
{
  const nonce = ('twowin-' + tail + '-' + Math.random().toString(36).slice(2, 10) + '-').padEnd(40, 'x');
  const asked = await req('/api/driver/pair-request', { token: null, body: { driver_id: W, nonce, device_label: 'iPhone · Safari' } });
  /* security-1: a new phone waits for an Operator's APPROVE. */
  await req('/api/operator/pair-requests', { body: { request_id: asked.data && asked.data.request_id, kind: 'DRIVER', action: 'APPROVE' } });
  const polled = await req('/api/driver/pair-request?nonce=' + nonce, { token: null });
  const tok = polled.data && polled.data.device_token;
  ok('a phone is paired for him', !!tok, polled.data && Object.keys(polled.data));
  const cur = tok ? await req('/api/driver/route/current?date=' + DAY, { token: tok }) : { data: null };
  const r = (cur.data && cur.data.route) || {};
  eq('his route carries the break: until 2:30 or later, before the first afternoon load',
    (r.breaks || []).map((b) => [hh(b.until) >= 14 * 60 + 30, b.before_load]), [[true, Math.min(...pmLoads)]]);
  const ph = (cur.data && cur.data.stops) || [];
  ok('  and every stop, morning and afternoon, with its load', ph.length === 4 && ph.filter((s) => pmLoads.has(s.load_index)).length === pm.length,
    ph.map((s) => [s.load_index, s.planned_arrival_min]));
}

console.log('\n== a one-window driver is planned exactly as before ==');
{
  const [D2] = await emptyDays((p) => req(p).then((x) => x.data).catch(() => null), { seed: 7208, count: 1 });
  await req('/api/operator/availability', { body: { date: D2, driver_id: W, response: 'YES', requested_start: '08:00', must_be_done_by: '12:00' } });
  await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'twowin-one-' + tail, customer_name: 'ZZ Twowin Solo ' + tail,
    phone: '(555) 014-' + tail, address: '700 Invented Break Ln, Cumming, GA 30040', service: 'STACKED', requested_date: D2, planned_date: D2,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const one = await req('/api/operator/plan?date=' + D2);
  const a = (((one.data && one.data.plan) || {}).assignments || []).find((x) => x.driver_id === W) || {};
  eq('no parts, no break, done by 12', [a.parts, (a.load_segments || []).some((s) => s.break_until), hh(a.finishes) <= 12 * 60], [undefined, false, true]);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
