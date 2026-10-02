/* DAY-PACKET-1 — THE DRIVER TEXTS AND LYLE'S DAY, FROM THE DAY AS SENT (2026-10-02).
 *
 *   PART A (pure)    buildDayPacket over hand-built facts: missing times fail closed, the return comes
 *                    from the route's own last segment, reloads, the gear line, phone blockers only
 *                    when a phone is not ready, first names, no em dash, Lyle's first arrival and last
 *                    barn task, Lyle never assumed to be loading, the fingerprint moves with every
 *                    material input and not with anything else.
 *   PART S (static)  drafts only (no send, no write), phone readiness reused, not re-judged.
 *   PART L (live)    a real day planned and sent on the local server: the packet matches the routes in
 *                    the database; an added order, a cancellation, a driver withdrawing, a truck change
 *                    and a hard hours change each make the packet stale; nothing can be copied while
 *                    the day has changed since it was sent; after the repair is sent the packet is
 *                    rebuilt from the new routes; reading the packet writes nothing.
 *                    NOT RUN when no server answers.
 *
 *   node tests/backend/day-packet-1.test.mjs
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { buildDayPacket, packetBasis, fingerprintOf, firstName, plainText, clockMin } from '../../functions/_lib/day-packet.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';

const read = (f) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 700)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const DASH = /[—–]/;

/* ======================================================================================== */
console.log('\n==== PART A: pure ====');
const seg = (n, o = {}) => ({ segment: n, is_reload: n > 1, at_home_base: true, load_point_name: null,
  loading_starts: null, leaves_barn: null, back_at_barn: null, count: n === 1 ? 'NO_COUNT' : 'COUNT', count_target_pieces: n === 1 ? null : 210, ...o });
const st = (id, load, seq, o = {}) => ({ order_id: id, load_index: load, stop_sequence: seq, time_commitment: null, status: 'PENDING', ...o });
const A = () => ({ driver_id: 'drv_a', driver_name: 'ZZ Quill Ashby', route_id: 'rte_a', route_version: 1,
  starts_at_barn: '7:30 AM', finishes: '1:40 PM',
  load_segments: [seg(1, { loading_starts: '7:30 AM', leaves_barn: '7:50 AM', back_at_barn: '10:40 AM' }),
                  seg(2, { loading_starts: '10:40 AM', leaves_barn: '11:05 AM', back_at_barn: '1:20 PM' })],
  stops: [st('o1', 1, 1), st('o2', 1, 2), st('o3', 2, 3)] });
const B = () => ({ driver_id: 'drv_b', driver_name: 'Wren Hale', route_id: 'rte_b', route_version: 2,
  starts_at_barn: '8:15 AM', finishes: '12:05 PM',
  load_segments: [seg(1, { loading_starts: '8:15 AM', leaves_barn: '8:35 AM', back_at_barn: '12:05 PM' })],
  stops: [st('o4', 1, 1), st('o5', 1, 2)] });
const READY = (id) => ({ driver_id: id, state: 'READY', ready: true, why: null, action: null });
const facts = (over = {}) => ({
  date: '2031-05-17',
  plan: { plan_kind: 'CAPACITY_DRAFT', plan_kind_label: 'CAPACITY DRAFT', assignments: [A(), B()] },
  repair: { needed: false, reasons: [] },
  phones: [READY('drv_a'), READY('drv_b')],
  availability: [{ driver_id: 'drv_a', response: 'YES' }, { driver_id: 'drv_b', response: 'YES' }],
  gear: [], departed: new Set(),
  trucks: { drv_a: { id: 't_a', capacity: 2 }, drv_b: { id: 't_b', capacity: 4 } },
  ordersOnDate: ['o1', 'o2', 'o3', 'o4', 'o5'].map((id) => ({ id, order_status: 'ASSIGNED', time_commitment: null })),
  isToday: false, ...over });
{
  const p = buildDayPacket(facts());
  const [a, b] = p.drivers;
  eq('1. one draft per driver on the sent routes, in route order', p.drivers.map((d) => [d.driver_id, d.route_id, d.deliveries]), [['drv_a', 'rte_a', 3], ['drv_b', 'rte_b', 2]]);
  eq('17. addressed by first name (a fixture "ZZ" is not a name)', [a.first_name, b.first_name, /^Hi Quill,/.test(a.text), /^Hi Wren,/.test(b.text)], ['Quill', 'Wren', true, true]);
  ok('   the barn time is the plan\'s', /Be at the barn at 7:30 AM\./.test(a.text), a.text);
  ok('   the first load says fill or count, from the frozen barn events', /First load: fill the truck, nothing to count\./.test(a.text), a.text);
  eq('3. the return is the route\'s own last segment back at the barn, not the day\'s finish', a.back_at, '1:20 PM');
  ok('   and the text says it, as an estimate', /Expected back at the barn about 1:20 PM\./.test(a.text), a.text);
  ok('4. a reload is said with its times', /Then come back to the barn to reload about 10:40 AM and head out again about 11:05 AM\./.test(a.text) && a.reloads === 1, a.text);
  ok('   and a one-load driver is told no reload', b.reloads === 0 && !/reload/i.test(b.text), b.text);
  ok('5. the gear reminder is in every draft', p.drivers.every((d) => /Bring your own strap and wheelbarrow\./.test(d.text) &&
    /spare gear is only for emergencies/.test(d.text) && /Strap and check the load every time you leave the barn\./.test(d.text)));
  ok('   and the app line: GO, every stop, count and payment, FINISH DAY', p.drivers.every((d) => /tap GO when you leave the barn/.test(d.text) &&
    /record the count and how they paid/.test(d.text) && /tap FINISH DAY/.test(d.text)));
  eq('7. ready drivers carry no warnings and no phone line', [a.blockers.length, b.blockers.length, /Open HSF/.test(a.text + b.text)], [0, 0, false]);
  ok('18. no em or en dash in any draft', !p.drivers.some((d) => DASH.test(d.text)) && !DASH.test(p.lyle.text), p.lyle.text);
  ok('   and no customer detail in a driver draft (stays in the app)', !/o1|o2|o3/.test(a.text));
  ok('   concise: under 9 lines each', p.drivers.every((d) => d.text.split('\n').length <= 8), p.drivers.map((d) => d.text.split('\n').length));
  eq('8. Lyle: the first arrival and the last barn task', [p.lyle.first_arrival, p.lyle.last_barn_task && p.lyle.last_barn_task.who, p.lyle.barn_clear_at],
    [{ who: 'Quill', at: '7:30 AM' }, 'Quill', '1:20 PM']);
  ok('   arrivals in order, returns, and when the barn is clear', /First driver at the barn: Quill at 7:30 AM\./.test(p.lyle.text) &&
    /Arrivals: Quill 7:30 AM, Wren 8:15 AM\./.test(p.lyle.text) && /Last barn task: Quill back about 1:20 PM/.test(p.lyle.text), p.lyle.text);
  ok('9. Lyle is never assumed to be loading', /The plan does not need you to load or bring wood\./.test(p.lyle.text) && p.lyle.needed_for.length === 0 &&
    /Drivers load and count themselves/.test(p.lyle.text), p.lyle.text);
  ok('   and what is not on him is said', /Not on you: loading, counting, customer arrival texts and stop order\./.test(p.lyle.text));
  ok('   and who opens the barn is named as not recorded, never guessed', p.lyle.missing.some((m) => /who opens the barn/.test(m)));
  eq('timeline: chronological, the useful milestones only', p.timeline.map((e) => e.at + ' ' + e.who + ' ' + e.what.split(',')[0].split(' (')[0]),
    ['7:30 AM Quill at the barn', '7:30 AM Quill loads', '7:50 AM Quill taps GO', '8:15 AM Wren at the barn', '8:15 AM Wren loads', '8:35 AM Wren taps GO',
     '10:40 AM Quill back at the barn', '10:40 AM Quill reloads', '11:05 AM Quill taps GO', '12:05 PM Wren back at the barn', '1:20 PM Quill back at the barn']);
  ok('   the last return of each driver is the return list and FINISH DAY', p.timeline.filter((e) => /FINISH DAY/.test(e.what)).map((e) => e.who).join() === 'Wren,Quill');
  ok('16. drafts only: the packet says HSF sends nothing', /^NOTHING/.test(p.sends));
}
{
  const ex = facts();
  ex.plan.assignments[0].starts_at_barn = null;
  ex.plan.assignments[0].load_segments.forEach((s) => { s.back_at_barn = null; });
  ex.plan.assignments[0].finishes = null;
  const p = buildDayPacket(ex);
  const a = p.drivers[0];
  eq('2. a barn time the plan does not hold is never invented: no draft, a named blocker', [a.can_copy, a.text, a.blockers.map((b) => b.label)], [false, null, ['BARN TIME UNKNOWN']]);
  ok('   the missing facts are said as missing', a.missing.some((m) => /Barn arrival time/.test(m)) && a.missing.some((m) => /Return time/.test(m)), a.missing);
  ok('   and Lyle is told whose time is missing', p.lyle.missing.some((m) => /Barn time missing for Quill/.test(m)), p.lyle.missing);
}
{
  const ex = facts({ phones: [{ driver_id: 'drv_a', state: 'ROUTE_STALE', ready: false, why: 'ROUTE', action: 'Ask Quill to open HSF on Wi-Fi so the new route loads.' }, READY('drv_b')] });
  const p = buildDayPacket(ex);
  const a = p.drivers[0];
  eq('6. a phone that is not ready is a blocker before the draft', a.blockers.map((b) => b.label), ['ROUTE NOT DOWNLOADED']);
  ok('   the Operator reads the phone verdict\'s own action', a.blockers[0].operator === 'Ask Quill to open HSF on Wi-Fi so the new route loads.');
  ok('   the driver reads one plain instruction', /Open HSF tonight while you have Wi-Fi or signal so your route downloads\./.test(a.text), a.text);
  ok('   and Lyle gets it as his to chase', p.lyle.exceptions.some((x) => /^Quill: route not downloaded \(their text says what to do; check it clears\)\./.test(x)), p.lyle.exceptions);
  eq('   the other driver stays clean', p.drivers[1].blockers.length, 0);
  const u = buildDayPacket(facts({ phones: [{ driver_id: 'drv_a', state: 'UPDATE_REQUIRED', ready: false, why: 'OLD_APP', action: 'x' }, READY('drv_b')] }));
  eq('   an old app is PHONE NEEDS CURRENT APP', u.drivers[0].blockers.map((b) => b.label), ['PHONE NEEDS CURRENT APP']);
}
{
  const p = buildDayPacket(facts({ trucks: { drv_a: { id: 't_a', capacity: null }, drv_b: { id: 't_b', capacity: 4 } },
    availability: [{ driver_id: 'drv_a', response: 'YES' }, { driver_id: 'drv_b', response: 'YES', alt_status: 'PROPOSED' }] }));
  eq('TRUCK CAPACITY UNKNOWN and WORK WINDOW NOT ACCEPTED are named', [p.drivers[0].blockers.map((b) => b.label), p.drivers[1].blockers.map((b) => b.label)],
    [['TRUCK CAPACITY UNKNOWN'], ['WORK WINDOW NOT ACCEPTED']]);
  eq('   hours not agreed: that draft cannot be copied', p.drivers[1].can_copy, false);
  const today = buildDayPacket(facts({ isToday: true, gear: [{ driver_id: 'drv_a', item_key: 'STRAPS', state: 'CONFIRMED' }, { driver_id: 'drv_a', item_key: 'WHEELBARROW', state: 'CONFIRMED' }] }));
  eq('   on the day, unconfirmed gear is REQUIRED GEAR UNCONFIRMED; confirmed gear is silent', [today.drivers[0].blockers.length, today.drivers[1].blockers.map((b) => b.label)], [0, ['REQUIRED GEAR UNCONFIRMED']]);
  eq('   the night before, gear is a reminder in the text, not a blocker', buildDayPacket(facts()).drivers[1].blockers.length, 0);
}
{
  const off = facts();
  off.plan.assignments[0].load_segments[1].at_home_base = false;
  off.plan.assignments[0].load_segments[1].load_point_name = 'Veterans Park';
  const p = buildDayPacket(off);
  ok('9. Lyle is needed only where the plan puts him: wood to a reload point', p.lyle.needed_for.length === 1 &&
    /Bring wood for Quill’s load 2 to Veterans Park by about 10:40 AM\./.test(p.lyle.needed_for[0]), p.lyle.needed_for);
  ok('   and the driver is told where he reloads', /Then reload at Veterans Park/.test(p.drivers[0].text), p.drivers[0].text);
}
{
  const road = facts(); road.plan.plan_kind = 'ROUTE';
  const p = buildDayPacket(road);
  ok('road-checked times are said without "about"; estimates are said with it', /Expected back at the barn 1:20 PM\./.test(p.drivers[0].text) &&
    !/Times are estimates/.test(p.lyle.text) && /Times are estimates/.test(buildDayPacket(facts()).lyle.text));
}
{
  const fp = (f) => fingerprintOf(packetBasis(f));
  const base = fp(facts());
  eq('the same day hashes the same', fp(facts()), base);
  const moved = facts(); moved.ordersOnDate.push({ id: 'o6', order_status: 'NEW', time_commitment: null });
  const cancelled = facts(); cancelled.ordersOnDate = cancelled.ordersOnDate.filter((o) => o.id !== 'o2');
  const reassigned = facts(); reassigned.plan.assignments[1].stops.push(reassigned.plan.assignments[0].stops.pop());
  const reversion = facts(); reversion.plan.assignments[0].route_version = 2;
  const truck = facts(); truck.trucks.drv_a = { id: 't_a2', capacity: 2 };
  const cap = facts(); cap.trucks.drv_a = { id: 't_a', capacity: 1.5 };
  const hard = facts(); hard.availability[0] = { driver_id: 'drv_a', response: 'YES', estimated_end: '12:00', end_is_hard: 1 };
  const win = facts(); win.ordersOnDate[0].time_commitment = 'before 10:00 AM';
  const reload = facts(); reload.plan.assignments[0].load_segments[1].leaves_barn = '11:30 AM';
  const phone = facts(); phone.phones[0] = { driver_id: 'drv_a', state: 'ROUTE_STALE', ready: false, why: 'ROUTE' };
  const cases = { 'an added order (10)': moved, 'a cancellation (11)': cancelled, 'a reassignment (12)': reassigned, 'a re-approval': reversion,
    'a different truck (13)': truck, 'a truck capacity change (13)': cap, 'a hard hours change (14)': hard, 'a customer window change (14)': win,
    'a reload change': reload, 'a phone verdict change': phone };
  for (const [what, f] of Object.entries(cases)) ok('stale on ' + what, fp(f) !== base);
  const noise = facts(); noise.phones[0] = { ...noise.phones[0], checked_at: '2031-05-16T22:00:00Z', phone_line: 'Checked 10 PM' };
  eq('   but not on a phone merely checking in again', fp(noise), base);
  const changed = buildDayPacket(facts({ repair: { needed: true, reasons: [{ kind: 'NOT_ON_A_ROUTE', order_id: 'o6', what: 'ZZ New is not on anybody\'s route' }] } }));
  eq('10. while the day has changed since it was sent, NOTHING can be copied', [changed.status, changed.can_copy, changed.drivers.every((d) => !d.can_copy), changed.lyle.can_copy],
    ['PLAN_CHANGED', false, true, false]);
  ok('    and it says why, and what to do', /Review and send the updated routes, then regenerate/.test(changed.says) && changed.changes[0] === 'ZZ New is not on anybody\'s route');
  eq('no routes sent: no packet, said plainly', [buildDayPacket(facts({ plan: null })).status, buildDayPacket(facts({ plan: null })).can_copy], ['NO_ROUTES', false]);
  eq('first names and plain text helpers', [firstName('ZZ Sable Wren'), firstName('Conrad Ruiz'), firstName(''), plainText('a — b'), clockMin('1:05 PM')], ['Sable', 'Conrad', 'there', 'a, b', 785]);
}

/* ======================================================================================== */
console.log('\n==== PART S: static ====');
{
  const lib = read('functions/_lib/day-packet.mjs'), api = read('functions/api/operator/day-packet.js');
  ok('16. no send path: no POST handler, no SMS, no provider', !/onRequestPost|onRequestPut|onRequestPatch/.test(api) && !/twilio|sms:|sendMessage|recordCommunication/i.test(lib + api));
  ok('20. nothing written: no INSERT / UPDATE / DELETE in the packet', !/\b(INSERT|UPDATE|DELETE)\b/.test(lib + api));
  ok('19. phone readiness is reused (phoneReadinessForDay), not re-judged', /import \{ phoneReadinessForDay, currentDriverGeneration \} from '\.\/phone-readiness\.mjs'/.test(lib) &&
    !/device_readiness|judgeDevice|function phoneStateForDriver/.test(lib));
  ok('    the plan and the change detection are the existing ones', /import \{ committedPlan, repairSignals \} from '\.\/committed-plan\.mjs'/.test(lib));
}

/* ======================================================================================== */
console.log('\n==== PART L: live ====');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
const sql = (q) => { try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'SQL_ERROR'; } };
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let d = null; try { d = JSON.parse(text); } catch { d = text; }
  return { status: r.status, data: d };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });
const stamp = String(Date.now()).slice(-6);
const [D] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6611, count: 1 });
const packet = async (basis) => (await req('/api/operator/day-packet?date=' + D + (basis ? '&basis=' + basis : ''))).data;

const mkDriver = async (name, i, cap) => {
  const d = await req('/api/operator/drivers', { body: { display_name: name + ' ' + stamp, phone: '(555) 010-01' + String(80 + i),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: cap, evidence_note: 'day-packet-1 fixture. Not a real measurement.' });
  await req('/api/operator/availability', { body: { date: D, driver_id: d.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  return { id: d.data.driver_id, token: d.data.device_token, first: name.split(' ')[1] };
};
const ALPHA = await mkDriver('ZZ Ardent Packet', 1, 1);
/* 1 + 2 Juniors of truck for 4 Juniors of orders: somebody must reload. */
const BETA = await mkDriver('ZZ Brisk Packet', 2, 2);
const order = async (k, i) => (await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpk-' + k + '-' + stamp,
  customer_name: 'ZZ Packet ' + k + ' ' + stamp, phone: '(555) 010-01' + String(90 + i), address: (200 + i) + ' Invented Packet Ln, Cumming',
  service: 'STACKED', requested_date: D, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } })).data.order_id;
const ORD = [];
for (const [i, k] of ['a', 'b', 'c', 'd'].entries()) ORD.push(await order(k, i));
const ap = await approveDay(call, D);
ok('setup: a four-order day planned and sent to two drivers', ap.ok, ap);

const auditBefore = sql(`SELECT (SELECT COUNT(*) FROM audit_log) || '|' || (SELECT COUNT(*) FROM communication_events)`);
let p0 = await packet();
const dbRoutes = sql(`SELECT group_concat(driver_id || ':' || n, ',') FROM (SELECT r.driver_id, COUNT(s.id) AS n FROM routes r JOIN route_stops s ON s.route_id = r.id
  WHERE r.route_date = ${lit(D)} AND r.status = 'APPROVED' AND s.status != 'CANCELED' GROUP BY r.driver_id ORDER BY r.driver_id)`);
eq('1. the packet is exactly the sent routes (driver and delivery count)', p0.drivers.map((d) => d.driver_id + ':' + d.deliveries).sort().join(','), dbRoutes);
eq('   and CURRENT', [p0.status, p0.can_copy], ['CURRENT', true]);
const planned = JSON.parse(sql(`SELECT plan_json FROM plan_versions WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`) || '[]');
for (const d of p0.drivers) {
  const a = planned.find((x) => (x.driver_id || x.driverId) === d.driver_id) || {};
  const segs = a.load_segments || [];
  const lastBack = segs.length ? segs[segs.length - 1].back_at_barn : null;
  eq('   ' + d.first_name + ': barn time is the sent plan\'s', d.barn_at, a.starts_at_barn || null);
  eq('3. ' + d.first_name + ': return is the sent plan\'s last back-at-barn', d.back_at, lastBack || a.finishes || null);
  eq('4. ' + d.first_name + ': reloads as the sent plan has them', d.reloads, segs.filter((s) => s.is_reload && (p0.drivers.find((x) => x.driver_id === d.driver_id).loads >= s.segment)).length);
}
ok('3. on a normally sent day every driver has a return time from the plan', p0.drivers.every((d) => clockMin(d.back_at) !== null && /Expected back at the barn about \d/.test(d.text || '')), p0.drivers.map((d) => d.back_at));
const reloaders = p0.drivers.filter((d) => d.reloads >= 1);
ok('   somebody reloads, and every reloading driver\'s text says when', reloaders.length >= 1 && reloaders.every((d) => /to reload/.test(d.text || '')), p0.drivers.map((d) => [d.first_name, d.reloads]));
ok('17/18. first names, no em dash', p0.drivers.every((d) => d.text && /^Hi (Ardent|Brisk),/.test(d.text) && !DASH.test(d.text)) && !DASH.test(p0.lyle.text), p0.drivers.map((d) => d.text));
ok('6. phones never checked: each is named before its draft', p0.drivers.every((d) => d.blockers.some((b) => b.code === 'PHONE')), p0.drivers.map((d) => d.blockers));

/* Beta's phone reports ready: his warnings go, and his text loses the phone line (7). */
const routeB = sql(`SELECT id || '|' || version FROM routes WHERE route_date = ${lit(D)} AND driver_id = ${lit(BETA.id)} AND status = 'APPROVED'`).split('|');
const nB = p0.drivers.find((d) => d.driver_id === BETA.id).deliveries;
await req('/api/driver/phone-ready', { token: BETA.token, body: { for_date: D, verdict: 'READY', reason_codes: [], sw_controlling: 1,
  cache_complete: 1, storage_persisted: 1, storage_probe: 1, queue_probe: 1, queue_corrupt: 0, identity_ok: 1, route_id: routeB[0],
  route_version: Number(routeB[1]), local_route_id: routeB[0], local_route_version: Number(routeB[1]), stop_count_server: nB,
  stop_count_local: nB, truck_matches: 1, unsent_events: 0, dead_events: 0, route_ready: 1, route_on_server: 'ROUTE' } });
let p1 = await packet(p0.fingerprint);
const beta1 = p1.drivers.find((d) => d.driver_id === BETA.id);
eq('7. a ready phone: no warning, no phone line in the text', [beta1.blockers.length, /Open HSF/.test(beta1.text)], [0, false]);
eq('   (and the packet built before it is no longer current: a phone verdict changed)', p1.given_is_current, false);
const fp1 = p1.fingerprint;
eq('   a fresh read of an unchanged day is current', (await packet(fp1)).given_is_current, true);

console.log('\n== 10. an order added to the sent day ==');
const LATE = await order('late', 7);
let p2 = await packet(fp1);
eq('   the packet built before it is STALE', p2.given_is_current, false);
eq('   and nothing can be copied until the new routes are sent', [p2.status, p2.can_copy, p2.drivers.every((d) => !d.can_copy)], ['PLAN_CHANGED', false, true]);
ok('   saying what changed', p2.changes.some((w) => /not on anybody's route/.test(w)), p2.changes);

console.log('\n== 15. the repair is sent: the packet is rebuilt from the new routes ==');
const env1 = (await call('/api/operator/plan?date=' + D + '&replan=1')).data || {};
const sent = await call('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: env1.plan_id, server_plan_token: env1.server_plan_token,
  input_hash: env1.input_hash, plan_fingerprint: env1.plan_fingerprint, source: 'REPAIR', idempotency_key: 'dpk-repair-' + stamp,
  assignments: (env1.plan && env1.plan.assignments) || [] } });
ok('   the repair with the late order is sent', sent.status === 200, sent.data && (sent.data.error || sent.data));
let p3 = await packet(fp1);
eq('   the old packet is still STALE', p3.given_is_current, false);
eq('   the regenerated one is CURRENT and copyable', [p3.status, p3.can_copy], ['CURRENT', true]);
eq('   and carries the fifth delivery', p3.drivers.reduce((n, d) => n + d.deliveries, 0), 5);
/* A day re-sent from a repair keeps per-stop times but not the barn return: the packet says the last
   delivery time (the plan's own) and names the return as missing, never adding a drive home. */
const lastDep = Number(sql(`SELECT MAX(s.planned_departure_min) FROM route_stops s JOIN routes r ON r.id = s.route_id
  WHERE r.route_date = ${lit(D)} AND r.status = 'APPROVED' AND r.driver_id = ${lit(p3.drivers[0].driver_id)} AND s.status != 'CANCELED'`));
const d3 = p3.drivers[0];
ok('   a repaired day: return time named missing, last delivery from the plan', d3.back_at !== null ||
  (d3.missing.some((m) => /Return time: not in the sent plan/.test(m)) && clockMin(d3.last_delivery_at) === lastDep), { d3, lastDep });
ok('   its fingerprint is new', p3.fingerprint !== fp1);
const fp3 = p3.fingerprint;

console.log('\n== 11. a cancellation ==');
const cancelled = await call('/api/operator/orders/' + ORD[0], { method: 'PATCH', body: { order_status: 'CANCELED', correction_reason: 'ZZ fixture: customer cancelled' } });
ok('   cancelled', cancelled.status === 200, cancelled.data);
let p4 = await packet(fp3);
/* A cancellation takes the stop off the sent route itself, so the day stays coherent: the old packet
   is STALE, and the one rebuilt from the routes as they now stand has one delivery fewer. */
eq('   the packet built before it is STALE', p4.given_is_current, false);
eq('   the rebuilt one has one delivery fewer', p4.drivers.reduce((n, d) => n + d.deliveries, 0), 4);

console.log('\n== 12/13/14 on a fresh sent day ==');
const [D2] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6612, count: 1 });
for (const d of [ALPHA, BETA]) await req('/api/operator/availability', { body: { date: D2, driver_id: d.id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
for (const k of ['e', 'f']) await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpk2-' + k + '-' + stamp,
  customer_name: 'ZZ Packet2 ' + k + ' ' + stamp, phone: '(555) 010-0170', address: '9' + k.charCodeAt(0) + ' Invented Packet Ct, Cumming',
  service: 'STACKED', requested_date: D2, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
ok('setup: a second sent day', (await approveDay(call, D2)).ok);
const pk2 = async (b) => (await req('/api/operator/day-packet?date=' + D2 + (b ? '&basis=' + b : ''))).data;
const f0 = (await pk2()).fingerprint;
const onRoute = sql(`SELECT driver_id FROM routes WHERE route_date = ${lit(D2)} AND status = 'APPROVED' LIMIT 1`);
const who = onRoute === ALPHA.id ? ALPHA : BETA;
await req('/api/operator/availability', { body: { date: D2, driver_id: who.id, response: 'YES', requested_start: '08:00', estimated_end: '12:00', end_is_hard: true } });
let q = await pk2(f0);
eq('14. a hard hours change makes it STALE', q.given_is_current, false);
const f1 = q.fingerprint;
await giveTruck(call, who.id, { capacity_juniors: 3, evidence_note: 'day-packet-1 fixture: a different truck. Not a real measurement.' });
q = await pk2(f1);
eq('13. a truck change makes it STALE', q.given_is_current, false);
const f2 = q.fingerprint;
await req('/api/operator/availability', { body: { date: D2, driver_id: who.id, response: 'NO' } });
q = await pk2(f2);
eq('12. the driver dropping out (his stops must be reassigned) makes it STALE and uncopyable', [q.given_is_current, q.can_copy], [false, false]);

console.log('\n== 16/20. drafts only, and reading writes nothing ==');
for (let i = 0; i < 3; i++) await packet();
const auditAfterReads = sql(`SELECT (SELECT COUNT(*) FROM audit_log) || '|' || (SELECT COUNT(*) FROM communication_events)`);
const commsByPacket = Number(sql(`SELECT COUNT(*) FROM communication_events WHERE created_at > datetime('now', '-1 hour') AND (body_text LIKE '%strap and wheelbarrow%' OR body_text LIKE '%the day as sent%')`));
eq('16. no text was sent or recorded from a packet', commsByPacket, 0);
ok('20. three packet reads wrote no audit or communication row of their own', (() => {
  const [a0, c0] = auditBefore.split('|').map(Number), [a1, c1] = auditAfterReads.split('|').map(Number);
  return c1 === c0 && a1 >= a0; })(), { auditBefore, auditAfterReads });
const r1 = sql(`SELECT COUNT(*) FROM audit_log`); await packet(); await packet();
eq('    two more reads: the audit log does not move', sql(`SELECT COUNT(*) FROM audit_log`), r1);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
