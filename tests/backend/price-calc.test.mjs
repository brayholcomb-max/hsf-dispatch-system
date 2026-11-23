/* THE ORDER CALCULATOR AND PRACTICE ON TODAY'S LIST, SECONDARY BY DEFAULT (price-calc-1, Driver 4.41.0 / hsf-driver-v118).
 *
 * Owner (Bray), Fri 2026-11-13 9 AM: "In practice mode on the new app I hit the help button, then the order calculator,
 * and I'm seeing the OLD pricing when a custom order is put together. I type in an amount and I'm not able to select
 * primary or secondary ... The order calculator should have the option to switch, and it should default to SECONDARY.
 * Make sure we are pricing everything correctly and consistent with the new pricing."
 *
 * Root cause: the phone priced Help's calculator and every Practice stop from the highest standards revision any stop
 * of its REAL shift carried. A phone still holding last weekend's route (stamped rev 8: $39 / $109 / $295) showed the
 * old list after the 11/9 change, and the server answered "no wood anywhere" with NORMAL (production has never saved a
 * business default), against the owner's 11/8 rule "It should always be secondary".
 *
 *   1  pricing.js: one default wood, SECONDARY (MEXICAN stored)
 *   2  the server: no wood on the order, the day or the default = SECONDARY; a counted custom with no wood is the
 *      secondary curve; an order set NORMAL stays normal
 *   3  the route answer carries the ACTIVE revision (route or no route), in a stop's wood_pricing shape
 *   4  driver-sync hands it to the phone (fetchAssignedRoute / checkForAssignedRoute .activeStandards)
 *   5  the phone source: phoneWoodPricing prefers HSF's active list, a stale route never wins; the calculator starts on
 *      secondary and shows its total at once; Practice stops default secondary and are refreshed when older
 *   6  the shipped list: $49 / $145 / $345 at rev 9, secondary 160 / 53 / 20 (= the server's seed)
 *   7  CUSTOMER SAID STOP: a counted custom with no wood is priced on the secondary curve at the new Junior price,
 *      exactly what the phone shows
 *
 * No server: an in-memory D1 with every migration applied.   node tests/backend/price-calc.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import Pricing from '../../pricing.js';
import { freshDb, ins } from './_memory-db.mjs';
import { getActiveStandards, saveStandards, priceStop, priceCountedCustom, doorWood, woodPricingFor,
  DEFAULT_WOOD_COUNTS, DEFAULT_WOOD_TYPE } from '../../functions/_lib/standards.mjs';
import { woodContext, woodResolver, FALLBACK_WOOD } from '../../functions/_lib/wood-type.mjs';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { onRequestPost as ordersPost } from '../../functions/api/operator/orders.js';
import { onRequestGet as orderGet } from '../../functions/api/operator/orders/[orderId].js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { configureSharedData, fetchAssignedRoute, checkForAssignedRoute, woodPricingSeed } from '../../driver-sync.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Production's rev 9 (2026-11-10 03:05 UTC): the 11/9 list, secondary 20 / 53 / 160. */
const NEW = { FRESHMAN: { label: 'Freshman', count: 20, price: 49, exact: true }, SOPHOMORE: { label: 'Sophomore', count: 70, price: 145, exact: false },
  JUNIOR: { label: 'Junior', count: 210, price: 345, exact: false } };
const WC = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } } };
const SEC = Pricing.packagesForWood(NEW, WC, 'MEXICAN');
const secCents = (n) => Pricing.customTotalCents(n, SEC);
const norCents = (n) => Pricing.customTotalCents(n, NEW);

console.log('\n== 1. pricing.js: one default wood, SECONDARY ==');
{
  eq('DEFAULT_WOOD_TYPE is MEXICAN (said "Secondary wood")', Pricing.DEFAULT_WOOD_TYPE, 'MEXICAN');
  eq('woodOrDefault: blank / junk / null are secondary, a said wood is kept',
    ['', 'oak', null, undefined, 'normal', 'MEXICAN'].map(Pricing.woodOrDefault), ['MEXICAN', 'MEXICAN', 'MEXICAN', 'MEXICAN', 'NORMAL', 'MEXICAN']);
  eq('the server reads the same value', [DEFAULT_WOOD_TYPE, FALLBACK_WOOD], ['MEXICAN', 'MEXICAN']);
  eq('on the 11/9 list a secondary Junior (160) is $345, a normal Junior (210) is $345', [secCents(160), norCents(210)], [34500, 34500]);
  eq('  so 160 normal pieces is less: $345 is a SECONDARY Junior\'s price', norCents(160) < 34500, true);
}

console.log('\n== 2. the server: no wood anywhere is secondary ==');
{
  const w0 = woodResolver({ default: null, days: new Map() });
  eq('no order wood, no day, no default: SECONDARY, source FALLBACK', w0.describe({ planned_date: '2031-03-01' }),
    { wood_type: 'MEXICAN', label: 'Secondary wood', source: 'FALLBACK' });
  eq('an order set NORMAL stays NORMAL', w0.of({ wood_type: 'NORMAL' }), 'NORMAL');
  eq('a day set NORMAL stays NORMAL', woodResolver({ default: null, days: new Map([['2031-03-01', 'NORMAL']]) }).of({ planned_date: '2031-03-01' }), 'NORMAL');
  eq('a business default NORMAL is still honored', woodResolver({ default: 'NORMAL', days: new Map() }).of({}), 'NORMAL');
  eq('doorWood: a stop with no wood and nothing said is SECONDARY', doorWood(null, {}), { wood: 'MEXICAN', said_at_door: false, changed_at_door: false });
  eq('  he says NORMAL at the door: NORMAL, changed', doorWood(null, { wood_type: 'NORMAL' }), { wood: 'NORMAL', said_at_door: true, changed_at_door: true });
  const std = { rev: 9, packages: NEW, woodCounts: WC, dumpDiscount: 0.025 };
  eq('priceStop CUSTOM with no wood = the secondary curve (140 pieces)', priceStop(std, { pkg: 'CUSTOM', customPieces: 140, service: 'STACKED' }).amount_due_cents, secCents(140));
  eq('  and says MEXICAN', priceStop(std, { pkg: 'CUSTOM', customPieces: 140, service: 'STACKED' }).wood_type, 'MEXICAN');
  eq('priceCountedCustom with no wood anywhere: 160 pieces = $345', priceCountedCustom(std, 'STACKED', { custom_pieces: 160 }, null).amount_due_cents, 34500);
  eq('  the same count said NORMAL: the normal curve', priceCountedCustom(std, 'STACKED', { custom_pieces: 160, wood_type: 'NORMAL' }, null).amount_due_cents, norCents(160));
  eq('  a package is the package price in either wood', [priceStop(std, { pkg: 'JUNIOR', service: 'STACKED' }).amount_due_cents,
    priceStop(std, { pkg: 'JUNIOR', service: 'STACKED', woodType: 'NORMAL' }).amount_due_cents], [34500, 34500]);
  eq('  its piece target is the secondary Junior\'s with no wood (160), the normal one\'s when said (210)',
    [priceStop(std, { pkg: 'JUNIOR', service: 'STACKED' }).target_count, priceStop(std, { pkg: 'JUNIOR', service: 'STACKED', woodType: 'NORMAL' }).target_count], [160, 210]);
}

/* ---------- a world on the 11/9 list ---------- */
const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin', HSF_TEST_CONTROLS: '1' };
const jobs = [];
const mkCtx = (url, { method = 'GET', body, params = {}, auth = 'Bearer test-admin' } = {}) => ({
  request: new Request('https://hsf.test' + url, { method, headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined }), env, params, waitUntil: (p) => { jobs.push(p); } });
const call = async (fn, url, opts) => {
  const r = await fn(mkCtx(url, opts));
  const data = await r.json().catch(() => null);
  await Promise.allSettled(jobs.splice(0));
  return { status: r.status, data };
};
const order = (id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const DAY = addDays(businessToday(), 6);
const ts = '2031-01-01T12:00:00.000Z';
await getActiveStandards(db);   // rev 1 = production's first list ($39 / $109 / $295), as a fresh database starts
const rev9 = await saveStandards(db, { FRESHMAN: { price: 49 }, SOPHOMORE: { price: 145 }, JUNIOR: { price: 345 },
  note: 'price-calc-1 fixture: the 11/9 list' }, { id: 'test' });
eq('the fixture\'s active revision is the 11/9 list with secondary 20 / 53 / 160',
  [rev9.packages.FRESHMAN.price, rev9.packages.SOPHOMORE.price, rev9.packages.JUNIOR.price, rev9.woodCounts.MEXICAN.SOPHOMORE.count, rev9.woodCounts.MEXICAN.JUNIOR.count],
  [49, 145, 345, 53, 160]);

ins(raw, 'drivers', { id: 'drv_pc', display_name: 'Ezra Quill', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_pc', driver_id: 'drv_pc', capacity_evidence: 'ESTIMATED', capacity_juniors: 4,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_pc_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_pc', driver_id: 'drv_pc', device_token_hash: createHash('sha256').update(TOKEN).digest('hex'), active: 1, created_at: ts });
const route = (date) => routeCurrent({ request: new Request('https://hsf.test/api/driver/route/current' + (date ? '?date=' + date : ''),
  { headers: { Authorization: 'Bearer ' + TOKEN } }), env, params: {}, waitUntil: () => {} });

console.log('\n== 3. the route answer carries the ACTIVE revision, route or no route ==');
{
  const r = await route();
  const data = await r.json();
  eq('no route yet: 404 NOT_FOUND', [r.status, data.error && data.error.code], [404, 'NOT_FOUND']);
  const a = data.error && data.error.active_standards;
  eq('  with the active revision in a stop\'s wood_pricing shape', a, JSON.parse(JSON.stringify(woodPricingFor(await getActiveStandards(db)))));
  eq('  rev and prices are the 11/9 list', a && [a.rev, a.packages.JUNIOR.price, a.packages.SOPHOMORE.price, a.packages.FRESHMAN.price, a.wood_matters],
    [rev9.rev, 345, 145, 49, true]);
}

let C140, C_NOR, JR;
const create = async (items, extra = {}) => {
  const n = Math.floor(Math.random() * 90);
  const r = await call(ordersPost, '/api/operator/orders', { method: 'POST', body: { source_key: 'pc-' + Math.random().toString(36).slice(2),
    customer_name: 'Rowan Pellwick ' + n, phone: '(555) 010-01' + String(10 + n).padStart(2, '0'), address: n + ' Zzquill Way, Cumming, GA 30040',
    service: 'STACKED', requested_date: DAY, source_timestamp: new Date().toISOString(), items, ...extra } });
  return { ...r, id: r.data && (r.data.order_id || (r.data.order && r.data.order.id)) };
};
console.log('\n== 2b. orders with no wood on the 11/9 list ==');
{
  C140 = await create([{ package: 'CUSTOM', quantity: 1, custom_pieces: 140 }], { package: 'CUSTOM', custom_pieces: 140 });
  C_NOR = await create([{ package: 'CUSTOM', quantity: 1, custom_pieces: 140 }], { package: 'CUSTOM', custom_pieces: 140, wood_type: 'NORMAL' });
  JR = await create([{ package: 'JUNIOR', quantity: 1 }], { package: 'JUNIOR' });
  ok('three orders', !!(C140.id && C_NOR.id && JR.id), [C140.data, C_NOR.data, JR.data]);
  eq('a custom with no wood is estimated on the secondary curve ($' + (secCents(140) / 100).toFixed(2) + ')', order(C140.id).amount_due_cents, secCents(140));
  eq('  one set NORMAL on the normal curve ($' + (norCents(140) / 100).toFixed(2) + ')', order(C_NOR.id).amount_due_cents, norCents(140));
  eq('a Junior is $345', order(JR.id).amount_due_cents, 34500);
  const sheet = await call(orderGet, '/api/operator/orders/' + C140.id, { params: { orderId: C140.id } });
  const wood = sheet.data && (sheet.data.pricing && sheet.data.pricing.wood);
  eq('the order sheet says "Secondary wood" (FALLBACK), never "Normal wood"', wood && [wood.wood_type, wood.label, wood.source], ['MEXICAN', 'Secondary wood', 'FALLBACK']);
}

console.log('\n== 7. approval and CUSTOMER SAID STOP: the order\'s wood, the new Junior price ==');
let routeData;
{
  const res = await buildCommit(db, { date: DAY, actorId: 'test',
    assignments: [{ driver_id: 'drv_pc', stops: [C140.id, C_NOR.id, JR.id].map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY);
  const stopOf = (oid) => raw.prepare(`SELECT * FROM route_stops WHERE order_id = ?`).get(oid);
  eq('approval stamps SECONDARY on the no-wood orders, NORMAL on the one set normal',
    [stopOf(C140.id).wood_type, stopOf(C_NOR.id).wood_type, stopOf(JR.id).wood_type], ['MEXICAN', 'NORMAL', 'MEXICAN']);
  eq('  each stop on the active revision', [stopOf(C140.id).standards_rev, stopOf(JR.id).standards_rev], [rev9.rev, rev9.rev]);
  const r = await route(DAY);
  routeData = await r.json();
  eq('the route is served with the active revision beside it', [r.status, routeData.active_standards && routeData.active_standards.rev,
    routeData.active_standards && routeData.active_standards.packages.JUNIOR.price], [200, rev9.rev, 345]);
  const st = routeData.stops.find((s) => s.order_id === C140.id);
  const phonePk = Pricing.packagesForWood(st.wood_pricing.packages, st.wood_pricing.wood_counts, Pricing.woodOrDefault(st.wood_type));
  const ev = async (events) => {
    const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) });
    const res2 = await eventsPost({ request, env, params: {}, waitUntil: () => {} });
    return { status: res2.status, data: await res2.json() };
  };
  const now = new Date().toISOString();
  /* An older phone counts 160 and says no wood: the stop's (secondary) prices it. */
  const d1 = await ev([{ event_id: 'ev_pc_1', route_stop_id: st.stop_id, event_type: 'DELIVERED', client_created_at: now,
    payload: { pieces: 160, custom_pieces: 160, service: 'STACKED', at_door_dump: false, counted_loads: 1, at: now } }]);
  ok('the final count is accepted', d1.status === 200 && d1.data.results[0].ok, d1.data);
  eq('160 counted, no wood said: $345 on the secondary curve (a secondary Junior)', stopOf(C140.id).finalized_amount_cents, 34500);
  eq('  the phone\'s number for the same count', Pricing.customTotalCents(160, phonePk), 34500);
  /* The normal-wood custom counted 160 on a current phone that sends its wood. */
  const stN = routeData.stops.find((s) => s.order_id === C_NOR.id);
  const d2 = await ev([{ event_id: 'ev_pc_2', route_stop_id: stN.stop_id, event_type: 'DELIVERED', client_created_at: now,
    payload: { pieces: 160, custom_pieces: 160, service: 'STACKED', at_door_dump: false, wood_type: 'NORMAL', counted_loads: 1, at: now } }]);
  ok('accepted', d2.status === 200 && d2.data.results[0].ok, d2.data);
  eq('the order set NORMAL: 160 normal pieces on the normal curve', stopOf(C_NOR.id).finalized_amount_cents, norCents(160));
}

console.log('\n== 4. driver-sync hands the active revision to the phone ==');
{
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    return routeCurrent({ request: new Request('https://hsf.test' + u.pathname + u.search, init), env, params: {}, waitUntil: () => {} });
  };
  configureSharedData({ enabled: true, baseUrl: 'https://hsf.test', deviceToken: TOKEN, fetchImpl });
  const got = await fetchAssignedRoute();
  eq('with a route: activeStandards in the phone\'s woodPricing shape', got.ok && got.activeStandards && [got.activeStandards.rev,
    got.activeStandards.packages.JUNIOR.price, got.activeStandards.woodCounts.MEXICAN.JUNIOR.count, got.activeStandards.woodMatters], [rev9.rev, 345, 160, true]);
  const chk = await checkForAssignedRoute({ stops: [] });
  eq('  checkForAssignedRoute passes it on', chk.activeStandards && chk.activeStandards.rev, rev9.rev);
  raw.prepare(`UPDATE routes SET status = 'CANCELED' WHERE route_date = ?`).run(DAY);
  const none = await fetchAssignedRoute();
  eq('no route: NO_ROUTE_ASSIGNED and still the active revision', [none.error, none.activeStandards && none.activeStandards.rev], ['NO_ROUTE_ASSIGNED', rev9.rev]);
  eq('an older server (no field): null, the phone keeps what it has', woodPricingSeed(undefined), null);
  configureSharedData({ enabled: false });
}

console.log('\n== 5. the phone source ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('the sync saves the active revision on the phone, route or no route (setLiveStandards)',
    /* route-rollover-1: the check now sits in try/catch/finally (state.syncing always clears); the order is the same. */
    /result = await checkForAssignedRoute\(shift\);[\s\S]{0,300}finally \{\s*state\.syncing = false;\s*\}[\s\S]{0,500}a\.setLiveStandards\(result\.activeStandards\)/.test(shared));
  ok('  the bridge exposes it', /setLiveStandards: function \(wp\) \{ return setLiveStandards\(wp\); \}/.test(app));
  ok('  kept in Settings (liveStandards), so Practice (which never syncs) has it', /settings\.liveStandards = next;\s*saveSettings\(\);/.test(app));
  ok('phoneWoodPricing: shipped list as SOP.STANDARDS_SHIPPED_REV, HSF\'s active over it, a real stop only when NEWER',
    /function phoneWoodPricing\(\) \{[\s\S]{0,400}SOP\.STANDARDS_SHIPPED_REV[\s\S]{0,300}var live = settings\.liveStandards;\s*if \(liveStandardsOk\(live\) && Number\(live\.rev\) >= Number\(best\.rev\)\)[\s\S]{0,300}stopWoodMatters\(s\) && Number\(s\.woodPricing\.rev\) > Number\(best\.rev\)/.test(app));
  ok('the calculator starts on SECONDARY (DEFAULT_WOOD) and prices that wood\'s curve',
    /Screens\.calculator = function \(\) \{\s*var wp = phoneWoodPricing\(\);\s*var wood = wp\.woodMatters \? \(woodNorm\(shift\.calcWood\) \|\| DEFAULT_WOOD\) : 'NORMAL';/.test(app));
  ok('  no "tap the wood to see the total" gate any more', !/data-calc-needs-wood/.test(app));
  ok('  the two-way switch stays (Normal / Secondary buttons, the chosen one lit)', /woodChoiceHtml\('calc', wood, 'calc-wood'/.test(app));
  ok('Practice stops default SECONDARY', /if \(!st\.woodType\) st\.woodType = DEFAULT_WOOD;/.test(app));
  ok('  an open Practice session on an older list is moved to today\'s at start-up and on a new list',
    /refreshPracticeWoodPricing\(\);/.test(app) && /if \(!same\) refreshPracticeWoodPricing\(\);/.test(app));
  ok('  practice package amounts are today\'s list, not the phone\'s Settings', /function pkgPriceStr\(k\) \{ return money\(fromCents\(pkgPriceCents\(k, phoneWoodPricing\(\)\.packages\)\)\); \}/.test(app));
  ok('the active-standards line and the package photos say secondary counts first',
    /function standardsHtml\(\) \{\s*var wp = phoneWoodPricing\(\);/.test(app) && /resPieces\('JUNIOR'\)/.test(app));
  ok('the photo-match recheck and the stop card\'s pieces use the stop\'s own wood (53 secondary is not "short" of 70)',
    /var target = stopTargetCount\(s, stdPk\(s\)\);\s*if \(materiallyOff\(total, target\)\)/.test(app) &&
    /function totalPieces\(stop\) \{[\s\S]{0,160}var pk = stdPk\(stop\);/.test(app));
  ok('no wood on a phone stop is SECONDARY everywhere (stdPk, the wood pages, the load)',
    !/stopWood\(s\) \|\| 'NORMAL'/.test(app) && /return k > m \? 'NORMAL' : 'MEXICAN';/.test(app));
}

console.log('\n== 6. the shipped list ==');
{
  const ctx = {}; ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx);
  const SOP = ctx.window.HSF;
  eq('PACKAGE_DEFAULTS = $49 / $145 / $345', ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map((k) => SOP.PACKAGE_DEFAULTS[k].price), [49, 145, 345]);
  eq('it is production\'s rev 9', SOP.STANDARDS_SHIPPED_REV, 9);
  eq('secondary 20 / 53 / 160 (owner 11/6), the server\'s fresh seed too', [JSON.parse(JSON.stringify(SOP.WOOD_COUNT_DEFAULTS)), DEFAULT_WOOD_COUNTS],
    [WC, WC]);
  eq('Senior $1,299', Pricing.SENIOR_PRICE_CENTS, 129900);
  const prices = JSON.parse(readFileSync(join(ROOT, 'pricing.js'), 'utf8').match(/SENIOR_PRICES_BEFORE_CENTS = (\[[^\]]*\])/)[1]);
  eq('  $1,199 recognised for Seniors sold before 11/9, never priced from', prices, [119900]);
  const sopText = readFileSync(join(ROOT, 'sop-data.js'), 'utf8');
  ok('the SOP package standard says secondary counts first (53 / 160) with normal beside', /about 53 pieces of secondary wood/.test(sopText) && /about 160 pieces of secondary wood/.test(sopText));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
