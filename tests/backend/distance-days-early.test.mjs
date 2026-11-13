/* OS1 FIELD LANE — A LONG DRIVE IS A DECISION DAYS EARLY, AND NEVER-MEASURED IS NOT LOCAL.
 *
 * WHAT THIS HOLDS (plan E R8, memory: long-distance fee):
 *
 *   an order whose drive nobody measured (distance_state NULL) no longer passes Review & Send as
 *     LOCAL: it is measured first, and one still unmeasured is said out loud, never a block
 *   the Saturday preflight BLOCKS on an unsettled long-distance fee, whatever day it is asked,
 *     with the one decision (PRICE THE DRIVE) as its button
 *   the map being off is a concern on the card ("not measured"), never a blocker
 *   adding an order or moving an address says the drive, the suggested fee and the decision
 *
 *   node tests/backend/distance-days-early.test.mjs   (the API half needs a dev server)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { freshDb, ins } from './_memory-db.mjs';
import { preflightFrom } from '../../functions/_lib/saturday-preflight.mjs';
import { preflight as commitPreflight } from '../../functions/_lib/day-commit.mjs';
import { measureUnmeasured, distanceForDay, distanceSummary }
  from '../../functions/_lib/distance-on-arrival.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const PLAN = { assignments: [{ driver_id: 'd1', driver_name: 'ZZ Arlo', starts_at_barn: '8:00 AM',
  finishes: '11:00 AM', paid_minutes: 180, loads: 1, reloads: 0 }] };
const base = { date: '2031-05-17', orders: 3, sales: 3, availableDrivers: 1, plan: PLAN,
  routes: 0, approvedRoutes: 0 };

console.log('\n== the preflight: a fee to settle blocks, an unmeasured address does not ==');
{
  const far = preflightFrom({ ...base, distance: { to_price: [{ order_id: 'o_far',
    customer_name: 'Orrin Cedarby', state: 'AWAITING_DISTANCE_FEE_APPROVAL', road_minutes: 55,
    proposed_fee_cents: 4000 }], not_measured: [] } });
  eq('an unsettled fee makes the day BLOCKED', far.state, 'BLOCKED');
  ok('  naming the customer and the drive', /Orrin Cedarby is 55 minutes from the barn/.test(far.detail), far.detail);
  ok('  with the suggested fee, labelled as the fee (PL-3)', /LONG-DISTANCE FEE: \$40\.00 \(suggested, not agreed yet\)/.test(far.detail), far.detail);
  eq('  and the one decision as the button', far.primary_action,
     { label: 'PRICE THE DRIVE', act: 'distance-open', id: 'o_far', date: '2031-05-17' });
  ok('  with no em dash in what Lyle reads', !/—/.test(far.detail + far.headline), far.detail);

  const early = preflightFrom({ ...base, availableDrivers: 0, distance: { to_price: [{ order_id: 'o_far',
    customer_name: 'Orrin Cedarby', state: 'MANUAL_QUOTE_REQUIRED', road_minutes: 95 }], not_measured: [] } });
  ok('days early, before anyone can drive, the blocker is already on the card',
     early.blockers.some((b) => b.code === 'LONG_DISTANCE_PRICE_REQUIRED'), early.blockers);

  const off = preflightFrom({ ...base, distance: { to_price: [], not_measured: [
    { order_id: 'o1', customer_name: 'Hazelmoor', state: 'UNCHECKED' },
    { order_id: 'o2', customer_name: 'Thornwell', state: 'NOT_MEASURED' }] } });
  ok('the map being off never blocks a Saturday',
     !off.blockers.some((b) => /DISTANCE/.test(b.code)) && off.state !== 'BLOCKED', off.state);
  ok('  but it is said, as a concern', off.warnings.some((w) => w.code === 'DISTANCE_NOT_MEASURED' &&
     /2 addresses are not measured for distance yet/.test(w.says)), off.warnings);

  const none = preflightFrom({ ...base });
  ok('a preflight asked without distance facts is unchanged (no invented blocker)',
     !none.blockers.some((b) => /DISTANCE/.test(b.code)) && none.distance === null, none.blockers);

  const hours = preflightFrom({ ...base, plan: { assignments: [{ ...PLAN.assignments[0],
      finishes: '5:30 PM', paid_minutes: 540 }] },
    availabilityRows: [{ driver_id: 'd1', response: 'YES', estimated_end: null, end_is_hard: 0 }],
    distance: { to_price: [{ order_id: 'o_far', customer_name: 'Orrin Cedarby',
      state: 'AWAITING_DISTANCE_FEE_APPROVAL', road_minutes: 55, proposed_fee_cents: 4000 }], not_measured: [] } });
  const t = (hours.things || []).find((x) => x.code === 'LONG_DISTANCE_PRICE_REQUIRED');
  ok('behind an open hours question the fee is still one of the things, with its own button',
     t && t.action && t.action.act === 'distance-open', hours.things);
}

console.log('\n== what the person adding the order is told ==');
{
  const s = distanceSummary({ state: 'AWAITING_DISTANCE_FEE_APPROVAL', minutes: 55.4, surcharge_cents: 4000 });
  ok('a long drive: minutes, fee and where to decide', s.needs_decision &&
     s.says === '55 minutes from the barn. LONG-DISTANCE FEE: $40.00 (suggested, not agreed yet). The customer has not been told. Price it from TODAY.', s);
  ok('  and says nothing is charged or told yet', s.customer_told === false, s);
  ok('too far for a formula says so', /too far for an automatic price/.test(
     distanceSummary({ state: 'MANUAL_QUOTE_REQUIRED', minutes: 95 }).says));
  const u = distanceSummary({ state: 'UNCHECKED' });
  ok('the map off is not a decision', u.needs_decision === false && /Nothing is blocked/.test(u.says), u);
  eq('local says nothing', distanceSummary({ state: 'LOCAL', minutes: 12 }).says, null);
}

console.log('\n== never measured is not LOCAL at Review & Send (real schema, in memory) ==');
{
  const { raw, db } = freshDb();
  const DAY = '2031-05-17', TS = '2031-05-10T12:00:00.000Z';
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'ZZ Arlo', phone: '(555) 010-0101', active: 1,
    role: 'DRIVER', training_status: 'READY', created_at: TS, updated_at: TS });
  /* A truck, or the approval stops at "no truck" before it ever looks at the drive. */
  ins(raw, 'trucks', { id: 'trk_1', driver_id: 'drv_1', name: 'ZZ pickup', capacity_juniors: 8,
    capacity_evidence: 'ESTIMATED', evidence_note: 'Test fixture: stated, not measured.', active: 1,
    created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_null', customer_name: 'Orrin Cedarby', canonical_key: 'ord_null',
    phone: '(555) 010-0102', address: '12 Invented Hollow Rd, Cumming', amount_due_cents: 29500,
    order_status: 'NEW', requested_date: DAY, pre_cutover: 0, data_mode: 'PRODUCTION',
    package: 'SOPHOMORE', service: 'STACKED', created_at: TS, updated_at: TS });
  const pre = await commitPreflight(db, { date: DAY,
    assignments: [{ driver_id: 'drv_1', stops: [{ order_id: 'ord_null' }] }] });
  ok('a never-measured order is not refused as a long drive (nothing is known)',
     !(pre.problems || []).some((p) => p.kind === 'LONG_DISTANCE_PRICE_REQUIRED'), pre.problems);
  const w = (pre.warnings || []).find((x) => x.kind === 'DISTANCE_NOT_CHECKED');
  ok('  and it is NOT silently LOCAL: the approval says nobody measured it',
     !!w && /nobody has measured the drive yet/.test(w.what) && (w.order_ids || []).includes('ord_null'),
     pre.warnings);

  const before = await distanceForDay(db, DAY);
  eq('the preflight counts it as not measured', before.not_measured.map((x) => x.state), ['NOT_MEASURED']);
  const n = await measureUnmeasured({}, db, DAY);
  eq('measuring the day tries it', n, 1);
  const row = await db.prepare(`SELECT distance_state FROM orders WHERE id = 'ord_null'`).first();
  eq('  with the map off it becomes UNCHECKED, never LOCAL', row.distance_state, 'UNCHECKED');
  const after = await distanceForDay(db, DAY);
  eq('  still a concern, still not a fee to price', [after.to_price.length, after.not_measured.length], [0, 1]);
  eq('a second pass measures nothing again', await measureUnmeasured({}, db, DAY), 0);
}

/* ------------------------------------------------------------------ API ------------------ */
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json',
      ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`);
  process.exit(failures ? 1 : 0);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9377, count: 1 });
let seq = 0;
const phone = () => '(555) 04' + String((++seq) % 10) + '-' + tail;
const makeOrder = (label, headers = {}) => call('/api/operator/orders', { headers, body: {
  source_type: 'MANUAL', source_key: 'far-' + stamp + '-' + label,
  customer_name: 'ZZ Far' + label + ' Cedarby ' + stamp, phone: phone(),
  address: label + ' Faraway Ridge ' + stamp + ', Dawsonville', service: 'STACKED', requested_date: DAY,
  source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });

console.log('\n== intake: the drive, the fee proposal and the decision, said at once ==');
const far = await makeOrder('A', { 'X-HSF-Test-Road-Minutes': '55', 'X-HSF-Test-Road-Miles': '38' });
ok('a 55-minute order is created', far.status === 200 && !!far.data.order_id, far.data);
ok('  and the response says the drive and that there is a decision',
   far.data.distance && far.data.distance.needs_decision === true &&
   /^55 minutes from the barn\. LONG-DISTANCE FEE: \$\d+\.\d{2} \(suggested, not agreed yet\)\. The customer has not been told\. Price it from TODAY\.$/.test(far.data.distance.says),
   far.data.distance);
const near = await makeOrder('B');
ok('an order the map could not check is created too', near.status === 200, near.data);
ok('  and is not a decision', !near.data.distance || near.data.distance.needs_decision === false, near.data.distance);

console.log('\n== the Saturday preflight blocks on it days early ==');
const made = await call('/api/operator/drivers', { body: { display_name: 'ZZ Far Driver ' + stamp,
  phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, made.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: made.data.driver_id,
  response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
{
  const pf = (await call('/api/operator/saturday-preflight?date=' + DAY)).data.preflight;
  const b = (pf.blockers || []).find((x) => x.code === 'LONG_DISTANCE_PRICE_REQUIRED');
  ok('an unsettled fee is a blocker on the card, not only at Review & Send', !!b, pf.blockers);
  ok('  naming this order', b && b.order_ids.includes(far.data.order_id), b);
  eq('  the card counts it', pf.distance && pf.distance.to_price, 1);
  ok('  the map being off for the other order is a concern, not a blocker',
     (pf.warnings || []).some((w) => w.code === 'DISTANCE_NOT_MEASURED' &&
       (w.order_ids || []).includes(near.data.order_id)) &&
     !(pf.blockers || []).some((x) => (x.order_ids || []).includes(near.data.order_id)), pf.warnings);
  if (pf.state === 'BLOCKED' && b && pf.blockers[0] === b) {
    eq('  and the button is the one decision', pf.primary_action && pf.primary_action.act, 'distance-open');
  }
}
{
  const ans = await call('/api/operator/distance', { body: { order_id: far.data.order_id,
    answer: 'WAIVED', note: 'Test fixture: neighbour of a regular.' } });
  eq('the owner settles it (waived with a reason)', ans.status, 200);
  const pf = (await call('/api/operator/saturday-preflight?date=' + DAY)).data.preflight;
  ok('and the blocker is gone', !(pf.blockers || []).some((x) => x.code === 'LONG_DISTANCE_PRICE_REQUIRED'),
     pf.blockers);
}

console.log('\n== OS1 review L4: the measure action\'s text is addressed like every other ==');
{
  const named = await call('/api/operator/orders', { headers: { 'X-HSF-Test-Road-Minutes': '55', 'X-HSF-Test-Road-Miles': '38' },
    /* owner rule 2026-10-06: Mr. is recorded, so the fee text says "Mr. Cedarby" (no "Mr." default). */
    body: { source_type: 'MANUAL', source_key: 'far-' + stamp + '-L4', customer_name: 'ZZ Measure Cedarby', title: 'Mr.', phone: phone(),
      address: 'L4 Faraway Ridge ' + stamp + ', Dawsonville', service: 'STACKED', requested_date: DAY,
      source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  const m = await call('/api/operator/distance', { headers: { 'X-HSF-Test-Road-Minutes': '55', 'X-HSF-Test-Road-Miles': '38' },
    body: { order_id: named.data.order_id, force: true } });
  eq('measuring answers', m.status, 200);
  const text = String((m.data && m.data.customer_message) || '');
  ok('  the text greets Mr. + last name', /^Hi Mr\. Cedarby,/.test(text), text);
  /* fee-text-1 (OWNER/LYLE 2026-11-03): the decision sheet's message is the fee sentence in Lyle's words. */
  ok('  keeps the owner\'s sentence', /Your address is about a 55-minute drive from where we store your firewood in Ball Ground\. Delivery is free within 45 minutes, so there is a \$\d+ long-distance delivery fee\. Does that work for you\?$/.test(text), text);
  ok('  and has no em dash', !/\u2014/.test(text), text);
  const bare = await call('/api/operator/orders', { headers: { 'X-HSF-Test-Road-Minutes': '55', 'X-HSF-Test-Road-Miles': '38' },
    body: { source_type: 'MANUAL', source_key: 'far-' + stamp + '-L4b', customer_name: 'Cedarby', phone: phone(),
      address: 'L4b Faraway Ridge ' + stamp + ', Dawsonville', service: 'STACKED', requested_date: DAY,
      source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  const mb = await call('/api/operator/distance', { headers: { 'X-HSF-Test-Road-Minutes': '55', 'X-HSF-Test-Road-Miles': '38' },
    body: { order_id: bare.data.order_id, force: true } });
  /* owner rule 2026-10-05, first name only when no reliable title; matches live since 38ebb0a: a first name alone is a draft greeted by that first name. */
  ok('first name only: a draft greeted by the first name, no title, no invented surname',
    mb.status === 200 && /^Hi Cedarby, this is (\w+ with )?High School Firewood\. /.test(String(mb.data.customer_message)) &&
    mb.data.last_name_needed === false, { customer_message: mb.data.customer_message, last_name_needed: mb.data.last_name_needed });
  ok('  and no "Mr."/"Ms." when no title is stored', !/\b(Mr|Ms|Mrs)\.|\bMiss\b/.test(String(mb.data.customer_message)), mb.data.customer_message);
  const blank = await call('/api/operator/orders', { headers: { 'X-HSF-Test-Road-Minutes': '55', 'X-HSF-Test-Road-Miles': '38' },
    body: { source_type: 'MANUAL', source_key: 'far-' + stamp + '-L4c', customer_name: '', phone: phone(),
      address: 'L4c Faraway Ridge ' + stamp + ', Dawsonville', service: 'STACKED', requested_date: DAY,
      source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  if (blank.status === 200 && blank.data && blank.data.order_id) {
    const mc = await call('/api/operator/distance', { headers: { 'X-HSF-Test-Road-Minutes': '55', 'X-HSF-Test-Road-Miles': '38' },
      body: { order_id: blank.data.order_id, force: true } });
    ok('an empty name: no draft, and the answer says a last name is needed',
      mc.status === 200 && mc.data.customer_message === null && mc.data.last_name_needed === true, mc.data);
    await call('/api/operator/distance', { body: { order_id: blank.data.order_id, answer: 'WAIVED', note: 'Test fixture.' } });
  } else {
    /* The order form refuses a blank name before any draft could exist: that is the same rule, earlier. */
    ok('an empty name: the order is refused before any draft exists', blank.status === 400, blank);
  }
  await call('/api/operator/distance', { body: { order_id: named.data.order_id, answer: 'WAIVED', note: 'Test fixture.' } });
  await call('/api/operator/distance', { body: { order_id: bare.data.order_id, answer: 'WAIVED', note: 'Test fixture.' } });
}

console.log('\n== moving an address says the new drive ==');
{
  const moved = await call('/api/operator/orders/' + near.data.order_id, { method: 'PATCH',
    headers: { 'X-HSF-Test-Road-Minutes': '70', 'X-HSF-Test-Road-Miles': '50' },
    body: { address: '9 Further Ridge ' + stamp + ', Dahlonega' } });
  ok('the edit is saved', moved.status === 200, moved.data);
  ok('  and says whether there is a decision', moved.data.distance && typeof moved.data.distance.needs_decision === 'boolean',
     moved.data.distance);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
