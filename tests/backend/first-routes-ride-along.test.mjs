/* FIRST ROUTES: RIDE-ALONG WITH LYLE (owner rule 2026-10-17).
 *
 * Bray: "The ride-alongs to get people trained are always with the operator. The problem last time was that
 * when we were going to do it, they were trying to run stuff through the app, and the guy wasn't able
 * to access the app because he wasn't cleared. That clear shouldn't exist." Later the same evening:
 * "every driver should be marked ready so we don't run into this problem later on."
 *
 * So training_status never blocks pairing, app access, being given a route or approving one. A driver
 * who has never finished a delivery gets one plain, non-blocking marker for Lyle instead, on the plan
 * and on TODAY: "First routes: ride-along with Lyle". New drivers are READY by default.
 *
 *   PART M (in memory, real schema, real handlers)
 *     1. a new driver is READY by default (drivers.js, roster import)
 *     2. a NEEDS_TRAINING driver pairs his phone by name and the phone opens his route
 *     3. the assignment board: no TRAINING blocker, eligible, the ride-along marker, can_approve
 *     4. assignment options: a NEEDS_TRAINING driver is a choice; READY wins between equals
 *     5. the approval's validator: the day is sendable, with a DRIVER_FIRST_ROUTES warning
 *     6. TODAY: one WARN card for Lyle, never DRIVER_NOT_TRAINED; gone after his first day
 *     7. a NEEDS_TRAINING driver's deliveries are never orphaned for reassignment
 *     8. ranking: no exclusion-sized penalty; READY wins between equals
 *   PART S (local server, if one answers): a NEEDS_TRAINING driver is planned and APPROVED through
 *     the real APPROVE & SEND, and TODAY carries the ride-along card. NOT RUN when no server answers.
 *
 *   node tests/backend/first-routes-ride-along.test.mjs        (API=http://127.0.0.1:8788)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { sendCheck } from '../../functions/_lib/send-check.mjs';
import { rankDrivers } from '../../functions/_lib/recommend.mjs';
import { ownerOf, OWNERS } from '../../functions/_lib/task-ownership.mjs';
import { firstRouteDriverIds, RIDE_ALONG_WORDS } from '../../functions/_lib/first-routes.mjs';
import { onRequestPost as driversPost } from '../../functions/api/operator/drivers.js';
import { onRequestPost as rosterPost } from '../../functions/api/operator/roster.js';
import { onRequestGet as pairGet, onRequestPost as pairPost } from '../../functions/api/driver/pair-request.js';
import { onRequestGet as boardGet } from '../../functions/api/operator/assignment-board.js';
import { onRequestGet as optionsGet } from '../../functions/api/operator/assignment-options.js';
import { onRequestGet as reassignGet } from '../../functions/api/operator/suggest-reassignment.js';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestPost as pairReqPost } from '../../functions/api/operator/pair-requests.js';
import { onRequestGet as routeCurrentGet } from '../../functions/api/driver/route/current.js';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

let passes = 0, failures = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DAY = '2031-05-17', EARLIER = '2031-05-10', LATER = '2031-05-24', TS = '2031-05-01T12:00:00.000Z';

/* ======================================================================================== */
console.log('\n==== PART M: in memory ====');
const { raw, db } = freshDb();
ins(raw, 'standards_revisions', { id: 'std_fr', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 150, price: 225 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
const LYLE_T = 'hsfo_fr_lyle', BRAY_T = 'hsfo_fr_bray';
ins(raw, 'operator_devices', { id: 'opd_frj', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: TS });
ins(raw, 'operator_devices', { id: 'opd_frb', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY_T), active: 1, created_at: TS });
const env = { HSF_DB: db };
const call = async (fn, path, { token = LYLE_T, body = null, params = {} } = {}) => {
  const bg = [];
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fn({ request: new Request('https://x' + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }),
    env, params, waitUntil: (p) => bg.push(p) });
  const j = await res.json().catch(() => null);
  await Promise.allSettled(bg);
  return { status: res.status, data: (j && (j.data || j)) || null, error: (j && j.error) || null };
};
const driver = (id, name, { training = 'READY', yes = true, truck = true, phone = true } = {}) => {
  ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-03' + id.slice(-2), active: 1, role: 'DRIVER',
    training_status: training, driver_tier: 1, created_at: TS, updated_at: TS });
  if (truck) ins(raw, 'trucks', { id: 't_' + id, driver_id: id, name: 'ZZ pickup ' + id, capacity_juniors: 8,
    capacity_evidence: 'OBSERVED', evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1,
    created_at: TS, updated_at: TS });
  if (yes) ins(raw, 'driver_availability', { id: 'av_' + id, driver_id: id, delivery_date: DAY, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00', created_at: TS, updated_at: TS });
  if (phone) ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id, device_token_hash: 'h_' + id, label: 'phone', active: 1, created_at: TS });
};
const order = (id, name, date = DAY, extra = {}) => ins(raw, 'orders', { id, customer_name: name, canonical_key: id,
  phone: '(555) 010-04' + id.slice(-2), address: '12 Invented Hollow Rd, Cumming', amount_due_cents: 29500,
  order_status: 'ACKNOWLEDGED', requested_date: date, planned_date: date, pre_cutover: 0, data_mode: 'PRODUCTION',
  package: 'JUNIOR', service: 'STACKED', distance_state: 'LOCAL', created_at: TS, updated_at: TS, ...extra });

/* 1. NEW DRIVERS ARE READY BY DEFAULT. */
{
  const made = await call(driversPost, '/api/operator/drivers', { body: { display_name: 'ZZ Default Dana' } });
  const st = raw.prepare('SELECT training_status FROM drivers WHERE id = ?').get(made.data && made.data.driver_id);
  eq('1. a driver added with no training status is READY', [made.status, st && st.training_status], [200, 'READY']);
  const imp = await call(rosterPost, '/api/operator/roster', { body: { drivers: [{ display_name: 'ZZ Imported Ike' }] } });
  const row = raw.prepare(`SELECT training_status FROM drivers WHERE display_name = 'ZZ Imported Ike'`).get();
  eq('   a new name in a roster import with no status is READY', [imp.status, row && row.training_status], [200, 'READY']);
  const asked = await call(driversPost, '/api/operator/drivers', { body: { display_name: 'ZZ Asked Abe', training_status: 'NEEDS_TRAINING' } });
  const a = raw.prepare('SELECT training_status FROM drivers WHERE id = ?').get(asked.data && asked.data.driver_id);
  eq('   an explicit status is still kept (it is information)', a && a.training_status, 'NEEDS_TRAINING');
}

/* The day: Nate needs training and has never delivered; Rhea is READY and has. */
driver('drv_n1', 'ZZ Nate Newcomb', { training: 'NEEDS_TRAINING', phone: false });
driver('drv_r1', 'ZZ Rhea Veteran');
ins(raw, 'routes', { id: 'rte_r_old', route_date: EARLIER, driver_id: 'drv_r1', status: 'APPROVED', version: 1,
  approved_at: TS, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
order('ord_r_old', 'ZZ Old Customer', EARLIER, { order_status: 'COMPLETED' });
ins(raw, 'route_stops', { id: 'stp_r_old', route_id: 'rte_r_old', order_id: 'ord_r_old', stop_sequence: 1,
  status: 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });

/* 2. A NEEDS_TRAINING DRIVER PAIRS BY NAME AND OPENS THE APP. */
let nateToken = null;
{
  const names = await call(pairGet, '/api/driver/pair-request?names=1', { token: null });
  ok('2. a NEEDS_TRAINING driver is on the name picker', (names.data.drivers || []).some((d) => d.driver_id === 'drv_n1'), names.data);
  const nonce = 'frnonce_' + 'n'.repeat(24);
  const asked = await call(pairPost, '/api/driver/pair-request', { token: null, body: { driver_id: 'drv_n1', nonce, device_label: 'Nate phone' } });
  /* security-1 (owner 2026-11-29): the phone asks and an Operator approves it; training is still no gate. */
  eq('   tapping his name asks (no training clearance needed)', [asked.status, asked.data && asked.data.status], [200, 'PENDING']);
  const yes = await call(pairReqPost, '/api/operator/pair-requests', { body: { request_id: asked.data.request_id, kind: 'DRIVER', action: 'APPROVE' } });
  eq('   Lyle approves the phone', yes.data && yes.data.status, 'APPROVED');
  const polled = await call(pairGet, '/api/driver/pair-request?nonce=' + nonce, { token: null });
  nateToken = polled.data && polled.data.device_token;
  ok('   and the phone collects its credential', polled.status === 200 && polled.data.status === 'APPROVED' && !!nateToken, polled);
}

/* Two customers for the day, both on Nate's draft route. */
order('ord_a1', 'ZZ Ada Fairlane');
order('ord_b1', 'ZZ Bo Grantley');
ins(raw, 'routes', { id: 'rte_n1', route_date: DAY, driver_id: 'drv_n1', status: 'DRAFT', version: 0,
  data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
for (const [i, o] of ['ord_a1', 'ord_b1'].entries()) {
  ins(raw, 'route_stops', { id: 'stp_n' + i, route_id: 'rte_n1', order_id: o, stop_sequence: i + 1, status: 'PENDING',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  raw.prepare(`UPDATE orders SET order_status = 'ASSIGNED' WHERE id = ?`).run(o);
}

{
  const app = await call(routeCurrentGet, '/api/driver/route/current?date=' + DAY, { token: nateToken });
  /* The route is still a draft here, so the app answers as it does for any driver before approval: it knows
     him and his day (the approved download is proved in PART S). Not a 401/403 "not cleared". */
  ok('   the paired NEEDS_TRAINING phone is let into the app and told his day is being planned',
    app.status !== 401 && app.status !== 403 && !!(app.error && app.error.draft_pending) && app.error.draft_date === DAY, [app.status, app.error]);
}

/* 3. THE ASSIGNMENT BOARD. */
{
  const b = await call(boardGet, '/api/operator/assignment-board?date=' + DAY);
  const n = (b.data.drivers || []).find((d) => d.driver_id === 'drv_n1') || {};
  const r = (b.data.drivers || []).find((d) => d.driver_id === 'drv_r1') || {};
  ok('3. the board has no TRAINING blocker for anybody', (b.data.drivers || []).every((d) => !(d.blockers || []).some((x) => x.kind === 'TRAINING')), n.blockers);
  eq('   Nate (NEEDS_TRAINING, said yes, phone, truck) is eligible', n.eligible, true);
  eq('   and carries the ride-along marker in the owner’s words', [n.first_routes, n.ride_along], [true, RIDE_ALONG_WORDS]);
  eq('   Rhea, who has delivered before, has no marker', [r.first_routes, r.ride_along], [false, null]);
  ok('   the day lists Nate as a ride-along, informational, never blocking approval',
    (b.data.day.ride_alongs || []).length === 1 && b.data.day.ride_alongs[0].driver_id === 'drv_n1' &&
    b.data.day.ride_alongs[0].blocks_approval === false, b.data.day.ride_alongs);
  ok('   no day blocker names training', !(b.data.day.blocker_list || []).some((x) => /train|signed off/i.test(x.what + ' ' + x.kind)), b.data.day.blocker_list);
  eq('   the day the trainee carries can be approved', b.data.day.can_approve, true);
}

/* 4. ASSIGNMENT OPTIONS. */
{
  order('ord_c1', 'ZZ Cy Hollowell');
  const o = await call(optionsGet, '/api/operator/assignment-options?date=' + DAY + '&order_id=ord_c1');
  const all = (o.data.recommended || []).concat(o.data.other_available || []);
  const n = all.find((x) => x.driver_id === 'drv_n1');
  ok('4. a NEEDS_TRAINING driver is offered as a choice for a delivery', !!n && n.eligible === true, o.data);
  ok('   with the ride-along line on his row', !!n && n.ride_along === RIDE_ALONG_WORDS && (n.detail || []).includes(RIDE_ALONG_WORDS), n);
  ok('   and nobody’s blocker is training', (o.data.blocked || []).concat(all).every((x) => !(x.blockers || []).some((b) => b.kind === 'TRAINING')), o.data.blocked);
  raw.prepare(`DELETE FROM orders WHERE id = 'ord_c1'`).run();
}

/* 5. THE APPROVAL'S OWN VALIDATOR. */
{
  const plan = [{ driver_id: 'drv_n1', stops: [{ order_id: 'ord_a1' }, { order_id: 'ord_b1' }] }];
  const c = await sendCheck(db, { date: DAY, assignments: plan, eligible: ['ord_a1', 'ord_b1'], nowMs: Date.parse('2031-05-10T12:00:00Z') });
  ok('5. a day planned on a NEEDS_TRAINING driver is sendable', c.ok === true && c.refusal === null, c.blockers);
  const w = (c.warnings || []).find((x) => x.kind === 'DRIVER_FIRST_ROUTES');
  ok('   with one warning that names him and says ride-along with Lyle', !!w && w.driver_id === 'drv_n1' &&
    w.what.includes('ZZ Nate Newcomb') && w.what.includes(RIDE_ALONG_WORDS), c.warnings);
  ok('   and never the old "marked NEEDS_TRAINING, not READY"', !(c.warnings || []).some((x) => x.kind === 'DRIVER_NOT_READY' || /not READY/.test(x.what)), c.warnings);
  const vet = await sendCheck(db, { date: DAY, assignments: [{ driver_id: 'drv_r1', stops: [{ order_id: 'ord_a1' }, { order_id: 'ord_b1' }] }],
    eligible: ['ord_a1', 'ord_b1'], nowMs: Date.parse('2031-05-10T12:00:00Z') });
  ok('   a driver who has delivered before gets no ride-along warning', vet.ok && !(vet.warnings || []).some((x) => x.kind === 'DRIVER_FIRST_ROUTES'), vet.warnings);
}

/* 6. TODAY. */
{
  const t = (await call(todayGet, '/api/operator/today?date=' + DAY)).data;
  const cards = (t.needs_you || []).filter((n) => n.type === 'DRIVER_FIRST_ROUTES');
  eq('6. TODAY: one ride-along card for Nate', cards.map((c) => [c.driver_id, c.severity, c.title]), [['drv_n1', 'WARN', RIDE_ALONG_WORDS]]);
  ok('   it names him and tells Lyle to ride along', cards[0] && /ZZ Nate Newcomb/.test(cards[0].detail) && /Ride along with ZZ/.test(cards[0].recommended_action || ''), cards[0]);
  ok('   no card says he is not trained', !(t.needs_you || []).some((n) => n.type === 'DRIVER_NOT_TRAINED'), (t.needs_you || []).map((n) => n.type));
  eq('   the card is Lyle’s', ownerOf({ type: 'DRIVER_FIRST_ROUTES' }).owner, OWNERS.LYLE);
  /* Finishing a delivery on the day itself does not take the marker off that day. */
  raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = 'stp_n0'`).run();
  const same = await firstRouteDriverIds(db, ['drv_n1', 'drv_r1'], DAY);
  eq('   a delivery finished on his first day keeps the marker for that day', [...same], ['drv_n1']);
  const next = await firstRouteDriverIds(db, ['drv_n1'], LATER);
  eq('   and from the next day on he is no longer on his first routes', [...next], []);
  raw.prepare(`UPDATE route_stops SET status = 'PENDING' WHERE id = 'stp_n0'`).run();
}

/* 7. REASSIGNMENT. */
{
  const r = await call(reassignGet, '/api/operator/suggest-reassignment?date=' + DAY);
  ok('7. a NEEDS_TRAINING driver is not a broken driver: nothing of his needs reassigning',
    r.status === 200 && r.data.needs_repair === false && !(r.data.broken_drivers || []).some((b) => b.driver_id === 'drv_n1'), r.data);
}

/* 8. RANKING. */
{
  const ev = (id, training, response, completed = 5) => ({ driver_id: id, driver_name: id, training_status: training, driver_tier: 1,
    device_count: 1, availability: response ? { response } : null, truck: { capacity_juniors: 3, capacity_source: 'OBSERVED' },
    history: { completed_stops: completed, supervised_training_stops: 0, clean_money_stops: 0, five_star_reviews: 0, problems: 0,
      confidence: completed >= 10 ? 'GOOD_HISTORY' : (completed >= 3 ? 'SOME_HISTORY' : 'LIMITED_HISTORY') } });
  const r1 = rankDrivers([ev('ready_unanswered', 'READY', null), ev('trainee_yes', 'NEEDS_TRAINING', 'YES', 0)]);
  eq('8. a trainee who said YES ranks above a READY driver who has not answered', r1.map((x) => x.driver_id), ['trainee_yes', 'ready_unanswered']);
  ok('   and is not "not for a solo route"; his first routes are said', !/solo route/i.test(r1[0].all_reasons.join(' ')) &&
    r1[0].all_reasons[0] === 'first routes: ride-along with Lyle', r1[0].all_reasons);
  const r2 = rankDrivers([ev('trainee', 'NEEDS_TRAINING', 'YES'), ev('ready', 'READY', 'YES')]);
  eq('   between equals, the READY driver is first', r2.map((x) => x.driver_id), ['ready', 'trainee']);
}

/* 9. THE OPERATOR SCREENS DRAW IT (source contract; the browser suites draw the cards themselves). */
{
  const { readFileSync } = await import('node:fs');
  const op = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  const route = op.slice(op.indexOf('function routeHtml('), op.indexOf('function routeHtml(') + 2500);
  ok('9. the plan\u2019s route card draws the board\u2019s ride_along line under the driver\u2019s name',
    /rideAlongFor\(m, d\.id\)/.test(route) && /data-ride-along/.test(route), null);
  const avail = op.slice(op.indexOf('function paintAvailRegion('), op.indexOf('function paintAvailRegion(') + 2000);
  ok('   the YES list on the plan screen shows it beside his name', /d\.ride_along/.test(avail) && /avl-ride/.test(avail), null);
  ok('   the TODAY card opens his roster row (where Lyle marks him TRAINED)', /t === 'DRIVER_FIRST_ROUTES'[\s\S]{0,400}roster-open/.test(op), null);
  ok('   and no screen still treats training as a blocker', !/kind === 'TRAINING'|DRIVER_NOT_TRAINED/.test(op), null);
}

/* ======================================================================================== */
console.log('\n==== PART S: the real APPROVE & SEND on a local server ====');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const up = await fetch(API + '/api/health').then((r) => r.status < 500).catch(() => false);
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API)) {
  notRun++; console.log('NOT RUN part S: API is not a loopback address');
} else if (!up) {
  notRun++; console.log('NOT RUN part S: no local server answers at ' + API);
} else {
  const req = async (path, opts = {}) => {
    const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const stamp = Date.now(), tail = String(stamp).slice(-4);
  const [date] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10617, count: 1 });
  const made = await req('/api/operator/drivers', { body: { display_name: 'ZZ Ride Trainee ' + stamp, phone: '(555) 061-' + tail,
    training_status: 'NEEDS_TRAINING', driver_tier: 1, issue_device: true } });
  const drv = made.data && (made.data.data || made.data);
  ok('S. a NEEDS_TRAINING driver is created with a phone', !!(drv && drv.driver_id && drv.device_token), made);
  const truck = await giveTruck(req, drv.driver_id, { capacity_juniors: 4, evidence_note: 'Test fixture: four Juniors observed. Not a real measurement.' });
  eq('   with an evidenced truck', truck && truck.status, 200);
  await req('/api/operator/availability', { body: { date, driver_id: drv.driver_id, response: 'YES' } });
  const ord = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'ride-' + stamp,
    customer_name: 'ZZ Ride Customer ' + stamp, phone: '(555) 062-' + tail, address: '7 Ride Along Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ok('   and one Junior order on the day', ord.status === 200, ord.data);
  const offered = await req('/api/operator/plan?date=' + date);
  const p = offered.data && (offered.data.data || offered.data);
  const mine = p && p.plan && p.plan.assignments.find((a) => a.driver_id === drv.driver_id);
  ok('   the planner gives the trainee the delivery', !!mine && mine.stops.length === 1, p && p.plan && p.plan.assignments);
  const res = await req('/api/operator/plan', { body: { date, action: 'APPROVE_ALL', plan_id: p.plan_id,
    server_plan_token: p.server_plan_token, input_hash: p.input_hash, plan_fingerprint: p.plan_fingerprint,
    idempotency_key: 'ride-' + stamp, assignments: p.plan.assignments.map((a) => ({ driver_id: a.driver_id,
      stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  const body = res.data && (res.data.data || res.data);
  eq('   APPROVE & SEND approves the day', res.status, 200);
  ok('   with the ride-along warning beside it, not a refusal', (body && body.warnings || []).some((w) => w.kind === 'DRIVER_FIRST_ROUTES' &&
    w.driver_id === drv.driver_id), body && body.warnings);
  const dl = await req('/api/driver/route/current?date=' + date, { token: drv.device_token });
  const dlb = dl.data && (dl.data.data || dl.data);
  ok('   and his phone downloads the route', dl.status === 200 && ((dlb && dlb.stops) || []).length === 1, [dl.status, dlb && dlb.stops && dlb.stops.length]);
  const t = await req('/api/operator/today?date=' + date);
  const tb = t.data && (t.data.data || t.data);
  ok('   Lyle’s TODAY says ride along with him', ((tb && tb.needs_you) || []).some((n) => n.type === 'DRIVER_FIRST_ROUTES' && n.driver_id === drv.driver_id), (tb && tb.needs_you || []).map((n) => n.type));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN ' + notRun);
process.exit(failures ? 1 : 0);
