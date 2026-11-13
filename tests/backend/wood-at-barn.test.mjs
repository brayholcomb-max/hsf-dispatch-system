/* THE DRIVER SAYS WHICH WOOD IS ON THE TRUCK (wood-at-barn-1, migration 0112, Operator 5.0H.146.1 / Driver 4.26.6 / v94).
 *
 * Owner, Sat 2026-10-24 9:40 PM: "When these guys get wood, they're going to need a feature (if they're delivering a
 * Junior) to say if it's Mexican wood or normal wood that they have. This needs to be perfect. I'm not going to be
 * able to tell you that." Against a real server and database:
 *
 *   1. an older phone (4.26.5) loads with no wood answer: accepted, every stop keeps its approved wood;
 *   2. WOOD_LOADED must name a wood; MEXICAN is recorded, every pending stop on the load becomes MEXICAN (BARN),
 *      the COUNT load's target is worked out again in Mexican pieces, and a replay is the same event;
 *   3. the latest answer by the phone's own time wins, so a late-flushed early answer never undoes a correction;
 *   4. the phone's download, the barn manifest, TODAY and the order sheet all say the wood he said;
 *   5. a custom count sent WITHOUT a wood (an old phone) is priced in the load's wood; a package price never moves;
 *   6. a re-approval keeps the wood he said (the approval statement is checked);
 *   7. the readout: stacked pieces per Junior by wood, from the COMPLETE counts the phone already sends.
 *
 * Synthetic ZZ data, 555-01xx-style numbers, invented streets.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/wood-at-barn.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from './_approve-helper.mjs';
import { readFileSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined && d.ok !== undefined ? d.data : d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9733, count: 1 });
const stamp = String(Date.now()).slice(-6);
const CUSTOM = 150;
const priceOf = async (items, wood) => Number(((await req('/api/operator/price', { body: {
  items, service: 'STACKED', wood_type: wood } })).data || {}).amount_due_cents);

const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Barnwood Driver ' + stamp, phone: '(555) 017-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id, TOKEN = drv.data && drv.data.device_token;
ok('a driver with a paired phone', !!DRIVER && !!TOKEN, drv.status);
await req('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'Wood-at-barn fixture. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });

const orders = {};
for (const [k, items] of [['junior', [{ package: 'JUNIOR', quantity: 1 }]], ['soph', [{ package: 'SOPHOMORE', quantity: 1 }]],
  ['custom', [{ package: 'CUSTOM', quantity: 1, custom_pieces: CUSTOM }]]]) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'barnwood-' + k + '-' + stamp,
    customer_name: 'ZZ Barnwood ' + k + ' ' + stamp, phone: '(555) 01' + (k.length % 10) + '-' + stamp.slice(-4),
    address: (k.length + 10) + ' Zzbarnwood ' + k + ' ' + stamp + ' Ln, Cumming', service: 'STACKED',
    /* price-calc-1: no wood now means SECONDARY (owner 11/8), so this day is set NORMAL on each order, the way an order
       the customer asked normal wood for is: the barn answer (secondary) is then a real change from the plan. */
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items, wood_type: 'NORMAL' } });
  orders[k] = o.data && o.data.order_id;
  await req('/api/operator/assign', { body: { order_id: orders[k], driver_id: DRIVER, date: DAY } });
}
ok('a Junior, a Sophomore and a custom order on the day', !!(orders.junior && orders.soph && orders.custom), orders);

const ap = await approveDay((p, x = {}) => req(p, x), DAY);
ok('the day is approved (normal wood, set on each order)', ap.ok, { status: ap.status, data: ap.data && ap.data.reason });

const current = async () => (await req('/api/driver/route/current?date=' + DAY, { token: TOKEN })).data || {};
let cur = await current();
const ROUTE = cur.route && (cur.route.route_id || cur.route.id);
const stopOf = (c, k) => ((c.stops || []).find((s) => s.order_id === orders[k]) || {});
ok('the route reached the phone', !!ROUTE, cur.route);
eq('every stop goes out as normal wood', ['junior', 'soph', 'custom'].map((k) => stopOf(cur, k).wood_type), ['NORMAL', 'NORMAL', 'NORMAL']);
const wp = stopOf(cur, 'junior').wood_pricing || {};
const MX = wp.wood_counts && wp.wood_counts.MEXICAN;
ok('the stop carries both woods to price and count by', !!(MX && MX.JUNIOR && wp.packages && wp.packages.JUNIOR), wp);
const NJ = Number(wp.packages.JUNIOR.count), NS = Number(wp.packages.SOPHOMORE.count);
const MJ = Number(MX.JUNIOR.count), MS = Number(MX.SOPHOMORE.count);
ok('  the Mexican Junior is fewer, bigger pieces (from the revision, never hard-coded)', MJ > 0 && MJ < NJ, { MJ, NJ });
const be = ((cur.route && cur.route.barn_events) || [])[0] || {};
const target = (j, s) => Math.ceil(((j + s + CUSTOM) * 105) / 100);
eq('one COUNT load, its target in normal pieces', [be.count, be.count_target_pieces], ['COUNT', target(NJ, NS)]);
const moneyOf = (st) => Number((st.snapshot || {}).amount_due_cents);
const juniorAtApproval = moneyOf(stopOf(cur, 'junior'));

const load = (body, token = TOKEN) => req('/api/driver/load', { token, body: { route_id: ROUTE, load_index: 1, ...body } });
const sheetWood = async (k) => ((await req('/api/operator/orders/' + orders[k])).data || {}).driver_wood || null;

console.log('\n== 1. an older phone: no wood answer, nothing changes ==');
{
  const r = await load({ event: 'LOAD_STARTED', write_key: 'bw-ls-' + stamp });
  eq('LOAD_STARTED without a wood is recorded', [r.status, r.data && r.data.recorded], [200, true]);
  ok('  and says nothing about wood', r.data && r.data.wood_type === undefined, r.data);
  cur = await current();
  eq('  every stop is still normal wood', ['junior', 'soph', 'custom'].map((k) => stopOf(cur, k).wood_type), ['NORMAL', 'NORMAL', 'NORMAL']);
  eq('  and nobody "said" a wood', await sheetWood('junior'), null);
}

console.log('\n== 2. WOOD_LOADED: Mexican wood on the truck ==');
{
  const bad = await load({ event: 'WOOD_LOADED', wood_type: 'OAK', write_key: 'bw-bad-' + stamp });
  eq('a wood that is not one of the two is refused', bad.status, 400);
  const t0 = new Date(Date.now() - 60000).toISOString();
  const r = await load({ event: 'WOOD_LOADED', wood_type: 'MEXICAN', write_key: 'bw-w1-' + stamp, client_created_at: t0 });
  eq('MEXICAN is recorded and applied', [r.status, r.data && r.data.wood_type, r.data && r.data.wood_applied], [200, 'MEXICAN', 'MEXICAN']);
  eq('  the COUNT target is worked out again in Mexican pieces', r.data && r.data.count_target_pieces, target(MJ, MS));
  const again = await load({ event: 'WOOD_LOADED', wood_type: 'MEXICAN', write_key: 'bw-w1-' + stamp, client_created_at: t0 });
  eq('  a replay of the same tap is the same event', again.data && again.data.already_recorded, true);
  cur = await current();
  eq('every stop on the load is Mexican wood now', ['junior', 'soph', 'custom'].map((k) => stopOf(cur, k).wood_type), ['MEXICAN', 'MEXICAN', 'MEXICAN']);
  eq('  and the phone still knows the plan was built in normal wood', stopOf(cur, 'junior').approved_wood_type, 'NORMAL');
  const w = await sheetWood('junior');
  eq('the order sheet: the driver said Mexican wood, at the barn, load 1', w && [w.wood_type, w.source, w.load_index], ['MEXICAN', 'BARN', 1]);
  const man = await req('/api/driver/load?date=' + DAY, { token: TOKEN });
  eq('the barn manifest says the load\'s wood', ((man.data && man.data.loads) || [])[0] && man.data.loads[0].wood_type, 'MEXICAN');
  const rows = ((await req('/api/operator/export?entity=route_load_events&format=json')).data || {}).rows || [];
  const wl = rows.filter((x) => x.route_id === ROUTE && x.event === 'WOOD_LOADED');
  eq('one WOOD_LOADED row (the replay wrote nothing), with its wood', wl.map((x) => x.wood_type), ['MEXICAN']);
  let frozen = null; try { frozen = JSON.parse(wl[0].barn_event_json); } catch { frozen = null; }
  eq('  carrying the target in that wood for the barn-count learning', frozen && [frozen.count_target_pieces, frozen.wood_type], [target(MJ, MS), 'MEXICAN']);
}

console.log('\n== 3. the latest answer (by the phone\'s time) wins ==');
{
  const later = new Date(Date.now() - 30000).toISOString();
  await load({ event: 'WOOD_LOADED', wood_type: 'NORMAL', write_key: 'bw-w2-' + stamp, client_created_at: later });
  cur = await current();
  eq('he corrects it to NORMAL: every stop follows', ['junior', 'soph', 'custom'].map((k) => stopOf(cur, k).wood_type), ['NORMAL', 'NORMAL', 'NORMAL']);
  const earlier = new Date(Date.now() - 50000).toISOString();
  const r = await load({ event: 'WOOD_LOADED', wood_type: 'MEXICAN', write_key: 'bw-w-late-' + stamp, client_created_at: earlier });
  eq('an EARLIER answer flushed late is recorded', r.data && r.data.recorded, true);
  cur = await current();
  eq('  but does not undo the correction', stopOf(cur, 'junior').wood_type, 'NORMAL');
  await load({ event: 'WOOD_LOADED', wood_type: 'MEXICAN', write_key: 'bw-w3-' + stamp, client_created_at: new Date(Date.now() - 20000).toISOString() });
  const conf = await load({ event: 'LOAD_CONFIRMED', wood_type: 'MEXICAN', write_key: 'bw-lc-' + stamp });
  eq('back to MEXICAN, and LOAD READY carries it too', [conf.data && conf.data.recorded, conf.data && conf.data.wood_type], [true, 'MEXICAN']);
  cur = await current();
  eq('  every stop is Mexican wood', ['junior', 'soph', 'custom'].map((k) => stopOf(cur, k).wood_type), ['MEXICAN', 'MEXICAN', 'MEXICAN']);
}

console.log('\n== 4. TODAY says the wood each driver loaded ==');
{
  const t = await req('/api/operator/today?date=' + DAY);
  const row = (((t.data && t.data.saturday && t.data.saturday.drivers) || [])).find((d) => d.driver_id === DRIVER);
  eq('his row: load 1, secondary wood (never "Mexican" on screen, pay-wood-1)', row && (row.load_woods || []).map((x) => [x.load_index, x.wood_type, x.label]), [[1, 'MEXICAN', 'Secondary wood']]);
}

console.log('\n== 5. money: the custom count in the load\'s wood, package prices unchanged ==');
{
  const mexCustom = await priceOf([{ package: 'CUSTOM', quantity: 1, custom_pieces: CUSTOM }], 'MEXICAN');
  const nCustom = await priceOf([{ package: 'CUSTOM', quantity: 1, custom_pieces: CUSTOM }], 'NORMAL');
  ok('150 Mexican pieces cost more than 150 normal ones', mexCustom > nCustom, { mexCustom, nCustom });
  eq('a Junior is the same price in either wood', await priceOf([{ package: 'JUNIOR', quantity: 1 }], 'MEXICAN'),
    await priceOf([{ package: 'JUNIOR', quantity: 1 }], 'NORMAL'));
  const cs = stopOf(cur, 'custom');
  const d = await req('/api/driver/events', { token: TOKEN, body: { events: [{
    event_id: 'bw-del-' + stamp, route_stop_id: cs.stop_id, event_type: 'DELIVERED', client_created_at: new Date().toISOString(),
    payload: { pieces: CUSTOM, custom_pieces: CUSTOM, service: 'STACKED', pkg: 'Custom order' } }] } });
  ok('an old phone\'s custom count (no wood in it) is accepted', d.status < 300, d.data);
  cur = await current();
  eq('  and priced in the load\'s Mexican wood', moneyOf(stopOf(cur, 'custom')), mexCustom);
  eq('the Junior\'s price did not move with the wood', moneyOf(stopOf(cur, 'junior')), juniorAtApproval);
}

console.log('\n== 6. a re-approval keeps the wood he said (the approval statement) ==');
{
  /* An approved day with a started load is re-approved only through a repair, which this suite does not stage; the
     statement every re-approval runs is checked instead: a stop whose wood the driver said keeps it. */
  const src = readFileSync(new URL('../../functions/_lib/day-commit.mjs', import.meta.url), 'utf8');
  ok('day-commit keeps wood_type when wood_source is set', /wood_type = CASE WHEN wood_source IS NOT NULL THEN wood_type ELSE \? END/.test(src));
}

console.log('\n== 7. the readout: stacked pieces per Junior, by wood ==');
{
  const before = (((await req('/api/operator/learning')).data || {}).wood_pieces || { rows: [] }).rows
    .find((r) => r.wood_type === 'MEXICAN' && r.package === 'JUNIOR') || { stops: 0 };
  const js = stopOf(cur, 'junior');
  const c = await req('/api/driver/events', { token: TOKEN, body: { events: [{
    event_id: 'bw-cmp-' + stamp, route_stop_id: js.stop_id, event_type: 'COMPLETE', client_created_at: new Date().toISOString(),
    payload: { pieces: 191, pkg: 'Junior', service: 'STACKED', wood_type: 'MEXICAN' } }] } });
  ok('the Junior is finished with its stacking count', c.status < 300, c.data);
  const l = (await req('/api/operator/learning')).data || {};
  const row = ((l.wood_pieces && l.wood_pieces.rows) || []).find((r) => r.wood_type === 'MEXICAN' && r.package === 'JUNIOR');
  ok('learning has the Mexican Junior row with the standard beside it', !!row && row.standard === MJ, row);
  eq('  one more Mexican Junior counted', row && row.stops, Number(before.stops) + 1);
  ok('  191 is inside what was counted', row && row.min <= 191 && row.max >= 191, row);
  ok('  every wood and package has a row', ((l.wood_pieces && l.wood_pieces.rows) || []).filter((r) => r.wood_type !== 'UNRECORDED').length === 6, l.wood_pieces);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
