/* THE OWNER'S CALL ON A TRUCK LOAD, END TO END (5.0H.80)
 *
 * The proof that "NO, SPLIT THIS LOAD" is a replan and not a rearranged card:
 * the decision is recorded, the planner honours it, the day really changes, and
 * undoing it puts the day back. Against the running dev server.
 *
 *   node tests/backend/load-fit-api.test.mjs
 */

import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8480, count: 1 });
const stamp = String(Date.now()).slice(-6);

/* A truck whose capacity is an ESTIMATE — nobody has watched a load go on it.
   That is the case the owner is questioning: the number is somebody's arithmetic,
   not a measurement, whether it came from the volume model or from a person. */
const d = await req('/api/operator/drivers', { method: 'POST', body: {
  display_name: 'ZZ Fit ' + stamp, phone: '(555) 084-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1 } });
const DRIVER = d.data && d.data.driver_id;
await giveTruck(call, DRIVER, { capacity_evidence: 'ESTIMATED', capacity_juniors: 2.65,
  evidence_note: 'Fixture estimate. Nobody has loaded this truck.' });
await req('/api/operator/availability', { method: 'POST', body: {
  date: DAY, driver_id: DRIVER, response: 'YES',
  requested_start: '08:00', estimated_end: '18:00' } });

const CAP = 2.65;
/* Three deliveries of one Junior each: two share a load on a 2.65 truck and the
   third forces a reload. The same shape as the real Saturday. */
const pieces = 210;
const ORDERS = [];
for (let i = 0; i < 3; i++) {
  const r = await req('/api/operator/orders', { method: 'POST', body: {
    customer_name: 'ZZ Fit Customer ' + i + ' ' + stamp,
    phone: '(555) 085-' + String(1000 + i).slice(-4),
    address: stamp + i + ' Fit Road',
    requested_date: DAY, planned_date: DAY,
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }],
    service: 'STACKED', payment_preference: 'CASH' } });
  ORDERS.push(r.data && r.data.order_id);
}
ok('three deliveries are booked', ORDERS.every(Boolean), ORDERS);

const planFor = async () => (await req('/api/operator/plan?date=' + DAY)).data;
const segsOf = (p) => (((p && p.plan && p.plan.assignments) || [])[0] || {}).load_segments || [];
const idsOn = (seg) => (seg.orders || []).map((o) => o.order_id).sort();
const shared = (p) => segsOf(p).find((s) => (s.orders || []).length > 1);

console.log('\n== the plan says what is physically on the truck ==');
const before = await planFor();
const sharedSeg = shared(before);
ok('two deliveries ride together on a load', !!sharedSeg, segsOf(before).map(idsOn));
let PAIR = sharedSeg ? idsOn(sharedSeg) : [];
if (sharedSeg) {
  ok('  the load says how many pieces of wood that is',
     Number(sharedSeg.pieces_total) === pieces * 2, { pieces_total: sharedSeg.pieces_total, each: pieces });
  eq('  and how many deliveries', sharedSeg.deliveries, 2);
  ok('  each delivery says its own pieces in words',
     (sharedSeg.orders || []).every((o) => /pieces/.test(String(o.physical_label || ''))),
     (sharedSeg.orders || []).map((o) => o.physical_label));
  ok('  the capacity carries its evidence',
     /model|measured|Nobody/i.test(String(sharedSeg.capacity_confidence || '')),
     sharedSeg.capacity_confidence);
  ok('  and the heaviest undecided load asks the owner',
     segsOf(before).filter((s) => s.needs_owner_confidence).length <= 1,
     segsOf(before).map((s) => s.needs_owner_confidence));
}

console.log('\n== "they do not fit" changes the day, not just the card ==');
{
  const r = await req('/api/operator/load-fit', { method: 'POST', body: {
    date: DAY, order_ids: PAIR, verdict: 'DOES_NOT_FIT' } });
  eq('the decision is accepted', r.status, 200, r.data);
  ok('  it reports the day before and the day after',
     !!(r.data && r.data.before && r.data.after), r.data);
  /* THE DAY REALLY MOVED. With three equal deliveries the truck still makes two
     trips — it is the wood on each trip that changed, which is the whole point.
     An extra load appears when the remaining deliveries cannot be re-packed,
     which is what happens on the real Saturday. */
  ok('  and the day is rebuilt, not relabelled',
     JSON.stringify(r.data.after.loads_detail) !== JSON.stringify(r.data.before.loads_detail),
     { before: r.data.before.loads_detail, after: r.data.after.loads_detail });
  ok('  and it never needs fewer trips than before',
     Number(r.data.after.loads) >= Number(r.data.before.loads),
     { before: r.data.before.loads, after: r.data.after.loads });

  const after = await planFor();
  const stillTogether = segsOf(after).some((s) => {
    const ids = idsOn(s); return PAIR.every((id) => ids.includes(id));
  });
  eq('the planner keeps them apart', stillTogether, false, segsOf(after).map(idsOn));
  eq('  every customer is still served',
     segsOf(after).reduce((n, s) => n + (s.orders || []).length, 0), 3, segsOf(after).map(idsOn));
  ok('  no load is over the truck',
     segsOf(after).every((s) => Number(s.capacity_used) <= Number(s.capacity_juniors) + 1e-9),
     segsOf(after).map((s) => s.capacity_used));
  ok('  and the decision is on the plan for the screen to show',
     ((after.plan.load_fit || {}).decisions || []).length === 1, (after.plan.load_fit || {}).decisions);

  /* IT IS NOT A NEW TRUCK SIZE. Nothing about the truck changed. */
  const caps = segsOf(after).map((s) => Number(s.capacity_juniors));
  ok('the truck capacity is untouched', caps.every((c) => Math.abs(c - CAP) < 0.001), { caps, CAP });
}

console.log('\n== the decision is listed, and can be taken back ==');
{
  const list = await req('/api/operator/load-fit?date=' + DAY);
  eq('the day lists one decision', ((list.data && list.data.decisions) || []).length, 1);
  eq('  as the owner checking before loading', list.data.decisions[0].source, 'OPERATOR_PRECHECK');
  ok('  with the amount it was judged against', Number(list.data.decisions[0].je_total) > 0,
     list.data.decisions[0]);

  const undo = await req('/api/operator/load-fit', { method: 'POST', body: {
    date: DAY, order_ids: PAIR, action: 'UNDO' } });
  eq('undoing is accepted', undo.status, 200, undo.data);
  const back = await planFor();
  const togetherAgain = segsOf(back).some((s) => {
    const ids = idsOn(s); return PAIR.every((id) => ids.includes(id));
  });
  eq('and the day goes back to what the model worked out', togetherAgain, true,
     segsOf(back).map(idsOn));
}

console.log('\n== it sends nothing ==');
{
  const routes = await req('/api/operator/routes?date=' + DAY);
  eq('no route was created by any of this', ((routes.data && routes.data.routes) || []).length, 0);
  const bad = await req('/api/operator/load-fit', { method: 'POST', body: {
    date: DAY, order_ids: [ORDERS[0]], verdict: 'DOES_NOT_FIT' } });
  eq('a decision about one delivery is refused', bad.status, 400, bad.data);
  const anon = await req('/api/operator/load-fit?date=' + DAY, { token: null });
  ok('and it is not open to the world', anon.status === 401 || anon.status === 403, anon.status);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
