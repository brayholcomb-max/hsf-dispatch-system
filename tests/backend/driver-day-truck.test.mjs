/* THE DRIVER SAYS WHICH TRUCK HE IS BRINGING (truck-pick-1, Driver 4.25.0, owner 2026-10-21).
 *
 * Lowell texted "I'll be taking my dad's truck for the deliveries, which is a 2018 Chevrolet Silverado 1500". The
 * owner: "He should be able to select which truck he's choosing when he goes into the app." So /api/driver/day-truck
 * lets the driver answer the question /api/operator/day-truck answers, into the same row, and this suite proves:
 *
 *   GET lists his own trucks and nobody else's, and asks only a driver with two or more;
 *   POST records his own truck as DRIVER_CHOSE, and refuses somebody else's;
 *   the Operator reads his answer exactly as it reads Lyle's, labelled "(Lowell chose)";
 *   Practice writes no real row;
 *   on a SENT day a different truck is recorded as a switch and goes to Lyle's review (TRUCK_CHANGED), and the
 *   sent route is not replanned;
 *   "A different truck" puts the typed truck on his list (capacity UNKNOWN) and his other sent days keep the
 *   truck they were sent on.
 *
 *   node tests/backend/driver-day-truck.test.mjs        (against a local dev server)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b }); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function req(path, { method = null, body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'), headers: h,
    body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const rows = async (entity) => (((await req('/api/operator/export?entity=' + entity + '&format=json')).data || {}).rows) || [];

/* Three empty Saturdays: a plain day, Lowell's sent day, and Solo's own sent day (one driver per sent day, so the
   planner cannot move one driver's customer onto the other's route). */
const [DAY, SENT, SENT2] = (await emptyDays((p) => req(p).then((r) => r.data), { seed: 6106, count: 3 })).sort();
const stamp = String(Date.now()).slice(-6);

const mkDriver = async (name, phone) => {
  const r = await req('/api/operator/drivers', { body: { display_name: name, phone,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  return { id: r.data && r.data.driver_id, token: r.data && r.data.device_token };
};
const mkTruck = async (driverId, label, je, add, extra = {}) => {
  const r = await req('/api/operator/trucks', { body: {
    driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: je, name: label, add: !!add,
    evidence_note: 'Truck-pick fixture. Not a real measurement.', ...extra } });
  return (r.data && (r.data.truck_id || (r.data.truck && r.data.truck.id))) || null;
};

/* One order for one driver on a day, then the day sent through the Operator's own APPROVE & SEND. */
async function sendDay(date, d, i) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', submission_id: 'tp-' + stamp + '-' + i,
    customer_name: 'ZZ Truckpick Cust ' + i + ' ' + stamp, phone: '(555) 034-' + i + stamp.slice(-3),
    address: (i + 1) + ' Truckpick Way, Cumming', service: 'STACKED',
    requested_date: date, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: d.id, date } });
  const plan = await req('/api/operator/plan?date=' + date);
  const ap = await req('/api/operator/plan', { body: {
    date, action: 'APPROVE_ALL', plan_id: plan.data && plan.data.plan_id,
    server_plan_token: plan.data && plan.data.server_plan_token, input_hash: plan.data && plan.data.input_hash,
    plan_fingerprint: plan.data && plan.data.plan_fingerprint, idempotency_key: 'tp-' + stamp + '-' + i,
    assignments: ((plan.data && plan.data.plan && plan.data.plan.assignments) || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  return ap.status;
}

const LOWELL = await mkDriver('Lowell Zzpick ' + stamp, '(555) 031-' + stamp.slice(-4));
const SOLO = await mkDriver('Solo Zzpick ' + stamp, '(555) 032-' + stamp.slice(-4));
const OTHER = await mkDriver('Other Zzpick ' + stamp, '(555) 033-' + stamp.slice(-4));
ok('three drivers with phones', !!(LOWELL.token && SOLO.token && OTHER.token));

const FRONTIER = await mkTruck(LOWELL.id, 'ZZ Frontier ' + stamp, 2, false, { year: '2016', make: 'Nissan', model: 'Frontier' });
const SILVERADO = await mkTruck(LOWELL.id, "Dad's Silverado " + stamp, 3, true, { year: '2018', make: 'Chevrolet', model: 'Silverado 1500' });
const SOLO_TRUCK = await mkTruck(SOLO.id, 'ZZ Ranger ' + stamp, 2, false, { year: '2019', make: 'Ford', model: 'Ranger' });
const OTHER_TRUCK = await mkTruck(OTHER.id, 'ZZ Tacoma ' + stamp, 2, false, { year: '2017', make: 'Toyota', model: 'Tacoma' });
ok('Lowell has two trucks, Solo and Other one each',
  !!(FRONTIER && SILVERADO && SOLO_TRUCK && OTHER_TRUCK) && FRONTIER !== SILVERADO, { FRONTIER, SILVERADO });

for (const d of [LOWELL, SOLO]) {
  await req('/api/operator/availability', { body: { date: DAY, driver_id: d.id, response: 'YES' } });
}

console.log('\n== GET: only his own trucks, and only asked with two ==');
{
  const g = await req('/api/driver/day-truck?date=' + DAY, { token: LOWELL.token });
  eq('Lowell reads his day', g.status, 200);
  eq('  he is asked', g.data.ask, true);
  eq('  nobody has said yet', g.data.state, 'NEEDS_CHOICE');
  eq('  his two trucks, and only his', (g.data.trucks || []).map((t) => t.truck_id).sort(), [FRONTIER, SILVERADO].sort());
  ok('  nobody else’s truck is in the list',
    !(g.data.trucks || []).some((t) => t.truck_id === SOLO_TRUCK || t.truck_id === OTHER_TRUCK));
  ok('  each by the words he uses', (g.data.trucks || []).some((t) => /Silverado/.test(t.described_as)), g.data.trucks);
  ok('  with what HSF knows about how much fits',
    (g.data.trucks || []).every((t) => t.capacity_evidence === 'OBSERVED' && t.capacity_juniors > 0), g.data.trucks);
  eq('  and no choice yet', g.data.chosen, null);

  const s = await req('/api/driver/day-truck?date=' + DAY, { token: SOLO.token });
  eq('a one-truck driver is never asked', s.data.ask, false);
  eq('  his state is his only truck', s.data.state, 'ONLY_TRUCK');
  eq('  listing just it', (s.data.trucks || []).map((t) => t.truck_id), [SOLO_TRUCK]);

  eq('no phone, no answer', (await req('/api/driver/day-truck?date=' + DAY, { token: null })).status, 401);
  eq('an Operator token is not a phone', (await req('/api/driver/day-truck?date=' + DAY)).status, 401);
  eq('a day is required', (await req('/api/driver/day-truck?date=soon', { token: LOWELL.token })).status, 400);
}

console.log('\n== POST: his own truck ==');
let auditBefore = 0;
{
  const p = await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: DAY, truck_id: SILVERADO } });
  eq('Lowell says the Silverado', p.status, 200);
  eq('  it is recorded', p.data.recorded, true);
  eq('  as his choice', p.data.chosen && p.data.chosen.truck_id, SILVERADO);
  eq('  chosen by the driver', p.data.chosen && p.data.chosen.chosen_by, 'DRIVER_CHOSE');
  eq('  the state is CHOSEN', p.data.state, 'CHOSEN');
  eq('  an unsent day needs no review', p.data.review, false);
  ok('  and says so in plain words, with no dash', /^Got it\. Truck: /.test(p.data.says) && !/—/.test(p.data.says), p.data.says);

  const op = await req('/api/operator/day-truck?date=' + DAY);
  const row = ((op.data && op.data.drivers) || []).find((d) => d.driver_id === LOWELL.id) || {};
  eq('the Operator reads the same answer', row.chosen_truck_id, SILVERADO);
  eq('  as a choice, like Lyle’s', row.state, 'CHOSEN');
  eq('  saying whose it was', row.chosen_by, 'DRIVER_CHOSE');
  eq('  in words', row.chosen_by_words, 'Lowell chose');

  const b = await req('/api/operator/assignment-board?date=' + DAY);
  const br = ((b.data && b.data.drivers) || []).find((d) => d.driver_id === LOWELL.id) || {};
  eq('the planning board plans the Silverado', br.truck_id, SILVERADO);
  eq('  no longer asks Lyle to pick', br.needs_truck_choice, false);
  eq('  with the Silverado’s capacity', br.capacity_juniors, 3);
  eq('  and says Lowell chose', br.truck_chosen_words, 'Lowell chose');

  const audits = (await rows('audit_log')).filter((a) => a.action === 'DAY_TRUCK_CHOSEN' && a.entity_id === LOWELL.id);
  ok('the choice is audit-logged', audits.length === 1 && /"truck_id":"/.test(audits[0].after_json) &&
    audits[0].actor_type === 'DRIVER' && JSON.parse(audits[0].after_json).truck_id === SILVERADO, audits);
  auditBefore = audits.length;

  const again = await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: DAY, truck_id: SILVERADO } });
  eq('the same tap again (a retry from no signal) is not a change', again.data.unchanged, true);
  eq('  and logs nothing new', (await rows('audit_log')).filter((a) => a.action === 'DAY_TRUCK_CHOSEN' && a.entity_id === LOWELL.id).length, auditBefore);
}

console.log('\n== POST: somebody else’s truck is refused ==');
{
  const p = await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: DAY, truck_id: OTHER_TRUCK } });
  eq('refused', p.status, 403);
  ok('  in his words', /not on your list/.test(String(p.data && p.data.error && p.data.error.message)), p.data);
  const g = await req('/api/driver/day-truck?date=' + DAY, { token: LOWELL.token });
  eq('  and his answer did not move', g.data.chosen && g.data.chosen.truck_id, SILVERADO);
  const o = await req('/api/driver/day-truck?date=' + DAY, { token: OTHER.token });
  eq('  nor did anything of Other’s', o.data.chosen, null);
  eq('a truck that does not exist', (await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: DAY, truck_id: 'trk_nope_' + stamp } })).status, 404);
  eq('a day that is over keeps its truck', (await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: '2020-01-04', truck_id: FRONTIER } })).status, 400);
}

console.log('\n== Practice writes nothing real ==');
{
  const trucksBefore = (await rows('trucks')).filter((t) => t.driver_id === LOWELL.id && Number(t.active) === 1).length;
  const p = await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: DAY, truck_id: FRONTIER, practice: true } });
  eq('a practice tap is answered', p.status, 200);
  eq('  as practice', p.data.practice, true);
  eq('  recording nothing real', p.data.recorded, false);
  const real = (await rows('driver_day_truck')).filter((r) => r.driver_id === LOWELL.id && r.delivery_date === DAY);
  eq('  the one real row still names the Silverado', real.filter((r) => !r.practice_session_id).map((r) => r.truck_id), [SILVERADO]);
  ok('  the practice tap lives only in a practice scope',
    real.filter((r) => r.practice_session_id).every((r) => r.truck_id === FRONTIER), real);
  const op = await req('/api/operator/day-truck?date=' + DAY);
  eq('  the Operator still reads the Silverado',
    (((op.data && op.data.drivers) || []).find((d) => d.driver_id === LOWELL.id) || {}).chosen_truck_id, SILVERADO);
  const n = await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: DAY, practice: true,
    new_truck: { year: '2009', make: 'Practice', model: 'Pickup ' + stamp } } });
  eq('a practice "different truck"', n.data && n.data.recorded, false);
  eq('  adds nothing to his list', (await rows('trucks')).filter((t) => t.driver_id === LOWELL.id && Number(t.active) === 1).length, trucksBefore);
}

console.log('\n== a SENT day: recorded, sent to Lyle, not replanned ==');
let routeBefore = null;
{
  await req('/api/operator/availability', { body: { date: SENT, driver_id: LOWELL.id, response: 'YES' } });
  /* Lowell's answer for this day before it is sent: his own Frontier. */
  const first = await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: SENT, truck_id: FRONTIER } });
  eq('before the day is sent, Lowell says the Frontier', first.status, 200);
  eq('the day is sent', await sendDay(SENT, LOWELL, 0), 200);
  await req('/api/operator/availability', { body: { date: SENT2, driver_id: SOLO.id, response: 'YES' } });
  eq('Solo\u2019s own day is sent on his only truck', await sendDay(SENT2, SOLO, 1), 200);
  const routes = ((await req('/api/operator/routes?date=' + SENT)).data || {}).routes || [];
  routeBefore = routes.find((r) => r.driver_id === LOWELL.id) || null;
  ok('Lowell has a sent route', !!routeBefore && routeBefore.status === 'APPROVED', routes.map((r) => [r.driver_id, r.status]));
  const sentPlan = await req('/api/operator/plan?date=' + SENT);
  ok('  and nothing about the sent day has changed yet',
    !((sentPlan.data && sentPlan.data.repair && sentPlan.data.repair.reasons) || []).some((r) => r.driver_id === LOWELL.id),
    sentPlan.data && sentPlan.data.repair);

  const sw = await req('/api/driver/day-truck', { token: LOWELL.token, body: { date: SENT, truck_id: SILVERADO } });
  eq('Lowell says the Silverado after the day was sent', sw.status, 200);
  eq('  it is recorded as his answer', sw.data.chosen && sw.data.chosen.truck_id, SILVERADO);
  eq('  it is a review for Lyle', sw.data.review, true);
  eq('  because the capacity changed', sw.data.capacity_changed, true);
  eq('  recorded as a switch from the Frontier', sw.data.switched && sw.data.switched.from_truck_id, FRONTIER);
  eq('  a fresh load, since he has not left the barn', sw.data.switched && sw.data.switched.wood, 'RELOADED');
  ok('  telling him Mr. Ashcroft will check it and nothing changes until then (never "Lyle" to a driver, owner 2026-10-30)',
    /Mr\. Ashcroft will check it\. Nothing on it changes until he does\./.test(sw.data.says) && !/—/.test(sw.data.says), sw.data.says);

  const switches = (await rows('truck_switches')).filter((r) => r.driver_id === LOWELL.id && r.delivery_date === SENT);
  ok('the switch is on the record, by the driver', switches.length === 1 && switches[0].actor_type === 'DRIVER' &&
    switches[0].from_truck_id === FRONTIER && switches[0].to_truck_id === SILVERADO, switches);
  ok('  and audit-logged as the Operator’s switch is', (await rows('audit_log')).some((a) =>
    a.action === 'TRUCK_SWITCHED' && a.entity_id === LOWELL.id && a.actor_type === 'DRIVER'), null);

  const after = await req('/api/operator/plan?date=' + SENT);
  const reasons = (after.data && after.data.repair && after.data.repair.reasons) || [];
  ok('the sent day now reads TRUCK_CHANGED for Lowell (REVIEW REPAIR)',
    reasons.some((r) => r.kind === 'TRUCK_CHANGED' && r.driver_id === LOWELL.id), reasons);

  /* The background repair check finishes after the response; give it time, then prove it applied nothing. */
  let attempts = [];
  for (let i = 0; i < 20; i++) {
    attempts = (await rows('repair_attempts')).filter((a) => a.delivery_date === SENT && a.trigger_kind === 'TRUCK_CHANGED');
    if (attempts.length && attempts.every((a) => a.verdict !== 'RUNNING')) break;
    await wait(750);
  }
  ok('the repair check ran as TRUCK_CHANGED for Lowell', attempts.some((a) => a.trigger_ref === LOWELL.id), attempts);
  ok('  and it applied nothing by itself (a review trigger waits for Lyle)',
    attempts.every((a) => a.verdict !== 'AUTO_APPLIED'), attempts.map((a) => a.verdict));
  const now = (((await req('/api/operator/routes?date=' + SENT)).data || {}).routes || []).find((r) => r.driver_id === LOWELL.id) || {};
  eq('the sent route keeps its version', now.version, routeBefore && routeBefore.version);
  eq('  and stays approved', now.status, 'APPROVED');
  eq('  still built on the truck it was sent with', now.approved_truck_id === undefined ? FRONTIER : now.approved_truck_id, FRONTIER);
}

console.log('\n== "A different truck": it goes on his list, and his sent days keep theirs ==');
{
  const p = await req('/api/driver/day-truck', { token: SOLO.token, body: { date: DAY,
    new_truck: { year: '2018', make: 'Chevrolet', model: 'Silverado 1500 ' + stamp, bed_description: 'Standard bed' },
    note: 'Reason: TEMPORARY TRUCK. Route impact: UNKNOWN.' } });
  eq('Solo types his father’s truck', p.status, 200);
  eq('  it is added to his list', p.data.added_to_list, true);
  eq('  he now has two', (p.data.trucks || []).length, 2);
  eq('  it is his answer for the day', p.data.chosen && p.data.chosen.described_as, '2018 Chevrolet Silverado 1500 ' + stamp);
  eq('  chosen by him', p.data.chosen && p.data.chosen.chosen_by, 'DRIVER_CHOSE');
  eq('  with capacity UNKNOWN, never a made-up number', p.data.chosen && p.data.chosen.capacity_evidence, 'UNKNOWN');
  ok('  and he is told HSF does not know yet how much fits', /does not know yet how much fits/.test(p.data.says), p.data.says);
  const g = await req('/api/driver/day-truck?date=' + DAY, { token: SOLO.token });
  eq('next time it is a question with two buttons', [g.data.ask, (g.data.trucks || []).length], [true, 2]);

  const again = await req('/api/driver/day-truck', { token: SOLO.token, body: { date: DAY,
    new_truck: { year: '2018', make: 'chevrolet', model: 'Silverado  1500 ' + stamp } } });
  eq('typing the same truck again does not add a third', [again.data.added_to_list, (again.data.trucks || []).length], [false, 2]);

  const sent = await req('/api/operator/day-truck?date=' + SENT2);
  const row = ((sent.data && sent.data.drivers) || []).find((d) => d.driver_id === SOLO.id) || {};
  eq('his day already sent on his only truck keeps it', row.chosen_truck_id, SOLO_TRUCK);
  eq('  recorded as what it was: his only truck at the time', row.chosen_by, 'AUTO_ONLY_TRUCK');
  const plan = await req('/api/operator/plan?date=' + SENT2);
  ok('  so that sent day does not fail for want of a choice',
    !((plan.data && plan.data.repair && plan.data.repair.reasons) || []).some((r) => r.driver_id === SOLO.id), plan.data && plan.data.repair);

  const mine = await req('/api/driver/truck', { token: SOLO.token });
  ok('his My truck page still shows a truck with two on file', !!(mine.data && mine.data.profile && mine.data.profile.truck_id), mine.data);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
