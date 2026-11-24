/* TWO KINDS OF WOOD (wood-type-1, migration 0111, Operator 5.0H.146.0 / Driver 4.26.5 / v93).
 *
 * Owner, Sat 2026-10-24 9 AM: HSF now sells "Mexican wood" beside its normal wood. Bigger pieces, same
 * pile, same price: a Mexican Junior is 180 pieces (normal 210; owner 11 AM, "more around 180", was 190 at 9 AM),
 * a Mexican Sophomore 60 (normal 70, the same third of a Junior), a
 * Freshman 20 either way, $295 / $109 / $39. A custom order is priced by the piece, so on the curve of its
 * wood: 180 Mexican pieces = $295, 210 normal pieces = $295. The stopgap that morning was standards rev 2
 * = 190 / 63 / 20 for everything, and the phones (which priced from their own 210) disagreed with it.
 *
 *   1  pricing.js: packagesForWood, the curve endpoints for both woods, prices never move, a one-list
 *      revision is the same for every wood
 *   2  phone and server agree: the phone's chain (seeded wood_pricing -> packagesForWood -> customTotalCents
 *      -> serviceTotalCents) equals priceCountedCustom for both woods, every service, a sweep of counts
 *   3  junior-equivalents and loads: a Mexican Junior is one Junior; 110 Mexican pieces is 110/160; a
 *      counted Mexican Junior is 160 pieces (target 168; rev 7, wood-160-1); the planner input agrees
 *   4  the migration on a production-shaped database (revs 1 / 2 / 3, rev 3 normal active): rev 4 = MAX + 1 with
 *      both woods at the ACTIVE row's prices and wage, revs 1-3 untouched, no business default written (NORMAL);
 *      the stopgap-active shape and a rev-1 database likewise; on a fresh one nothing
 *   5  which wood: order > day > default > NORMAL; the Operator endpoint; the order sheet PATCH; the
 *      list says it; the price preview follows it
 *   6  approval stamps the wood on the stop and the snapshot, packs the custom by its wood, prices it
 *   7  the driver: the route carries wood_type + wood_pricing; the seed; choosing the wood changes the
 *      price; the server finalizes a count with the wood the driver said, else the stop's
 *   8  nothing changes for orders with no wood and no setting; a stop on a one-list revision ignores the
 *      wood; the input hash gains nothing until a wood is set
 *   9  the phone source: stdPk goes through packagesForWood; the wood page; the payloads carry wood_type
 *  10  Practice and the Help counter (wood-practice-1)
 *  11  rev 7 (wood-160-1, owner 11/1): the exact POST /api/operator/standards body that makes the secondary Junior 160
 *
 * No server: an in-memory D1 with every migration applied.   node tests/backend/wood-type.test.mjs */
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import Pricing from '../../pricing.js';
import { freshDb, ins, d1Over } from './_memory-db.mjs';
import vm from 'node:vm';
import { getActiveStandards, getStandardsByRev, priceStop, priceCountedCustom, forWood, packagesFor, woodMatters,
  deriveStandards, saveStandards, woodPricingFor, DEFAULT_WOOD_COUNTS } from '../../functions/_lib/standards.mjs';
import { woodContext, woodResolver, hashPartForDay } from '../../functions/_lib/wood-type.mjs';
import { juniorEquivalent } from '../../functions/_lib/optimizer/adapter.mjs';
import { piecesFor } from '../../functions/_lib/physical-load.mjs';
import { countTargetPieces } from '../../functions/_lib/optimizer/vendor/optimizer/count.ts';
import { buildCommit, computeInputHash } from '../../functions/_lib/day-commit.mjs';
import { loadInputs } from '../../functions/_lib/day-inputs.mjs';
import { onRequestGet as woodGet, onRequestPost as woodPost } from '../../functions/api/operator/wood-type.js';
import { onRequestPost as ordersPost, onRequestGet as ordersList } from '../../functions/api/operator/orders.js';
import { onRequestGet as orderGet, onRequestPatch as orderPatch } from '../../functions/api/operator/orders/[orderId].js';
import { onRequestPost as pricePost } from '../../functions/api/operator/price.js';
import { onRequestPost as standardsPost } from '../../functions/api/operator/standards.js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { stopSeedFromSnapshot } from '../../driver-sync.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const NORMAL = { FRESHMAN: { label: 'Freshman', count: 20, price: 39 }, SOPHOMORE: { label: 'Sophomore', count: 70, price: 109 },
  JUNIOR: { label: 'Junior', count: 210, price: 295 } };
const STOPGAP = { FRESHMAN: { label: 'Freshman', count: 20, price: 39 }, SOPHOMORE: { label: 'Sophomore', count: 63, price: 109 },
  JUNIOR: { label: 'Junior', count: 190, price: 295 } };
/* wood-160-1 (owner 2026-11-01, standards rev 7): a secondary Junior is 160; Sophomore 60 and Freshman 20 unchanged. The fresh
   database seeds these (DEFAULT_WOOD_COUNTS). WC6 is rev 6 (180 / 60 / 20), which migration 0111 still writes as history. */
const WC = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 60 }, JUNIOR: { count: 160 } } };
const WC6 = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 60 }, JUNIOR: { count: 180 } } };
/* price-calc-1: the fresh database now seeds production's rev 8-9 counts (owner 11/6: Sophomore 53, a third of 160). */
const WC8 = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } } };

console.log('\n== 1. pricing.js: one price list, two woods ==');
{
  const mx = Pricing.packagesForWood(NORMAL, WC, 'MEXICAN');
  eq('Mexican counts 20 / 60 / 160', [mx.FRESHMAN.count, mx.SOPHOMORE.count, mx.JUNIOR.count], [20, 60, 160]);
  eq('  the Sophomore stays 60 (the 11/1 rule changed only the Junior)', mx.SOPHOMORE.count, 60);
  eq('  prices unchanged $39 / $109 / $295', [mx.FRESHMAN.price, mx.SOPHOMORE.price, mx.JUNIOR.price], [39, 109, 295]);
  ok('  the input is not mutated', NORMAL.JUNIOR.count === 210);
  ok('NORMAL is the list itself', Pricing.packagesForWood(NORMAL, WC, 'NORMAL') === NORMAL);
  ok('an unknown wood is NORMAL', Pricing.packagesForWood(NORMAL, WC, 'OAK') === NORMAL);
  ok('a revision with no wood counts is the same for every wood', Pricing.packagesForWood(NORMAL, null, 'MEXICAN') === NORMAL);
  eq('160 Mexican pieces = $295', Pricing.customTotalCents(160, mx), 29500);
  eq('210 normal pieces = $295', Pricing.customTotalCents(210, NORMAL), 29500);
  eq('60 Mexican pieces = $109 (the Sophomore)', Pricing.customTotalCents(60, mx), 10900);
  eq('70 normal pieces = $109', Pricing.customTotalCents(70, NORMAL), 10900);
  eq('20 pieces = $39 either way', [Pricing.customTotalCents(20, mx), Pricing.customTotalCents(20, NORMAL)], [3900, 3900]);
  const m110 = Pricing.customTotalCents(110, mx), n110 = Pricing.customTotalCents(110, NORMAL);
  eq('110 Mexican pieces: $109 + 50 x ($186/100) = $202', m110, 20200);
  eq('110 normal pieces: $109 + 40 x ($186/140) = $162.14', n110, 16214);
  ok('  a Mexican piece is worth more than a normal one (bigger)', m110 > n110, [m110, n110]);
  eq('above a Junior, the Junior rate of its wood: 320 Mexican = 2 Juniors', Pricing.customTotalCents(320, mx), 59000);
  eq('  and 180 Mexican pieces is more than a Junior now: 180 x $295/160', Pricing.customTotalCents(180, mx), Pricing.roundHalfUp(180 * 29500 / 160));
  eq('Better Value on 140 Mexican pieces: 20 more is a Junior', (Pricing.betterValue(140, mx) || {}).addPieces, 20);
  eq('woodMatters: two lists / one list', [Pricing.woodMatters(NORMAL, WC), Pricing.woodMatters(NORMAL, null)], [true, false]);
  eq('normalizeWoodType', ['mexican', ' Normal ', 'x', null].map(Pricing.normalizeWoodType), ['MEXICAN', 'NORMAL', null, null]);
}

/* ---------- a world ---------- */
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
const DAY = addDays(businessToday(), 4);
const DAY2 = addDays(businessToday(), 5);
const ts = '2031-01-01T12:00:00.000Z';

console.log('\n== 2. phone and server price a counted custom stop the same, in both woods ==');
const std0 = await getActiveStandards(db);
{
  eq('a fresh database seeds rev 1 with both woods', [std0.rev, std0.packages.JUNIOR.count, packagesFor(std0, 'MEXICAN').JUNIOR.count], [1, 210, 160]);
  ok('  and the wood matters on it', woodMatters(std0));
  /* The phone's inputs are exactly what the route sends (woodPricingFor), through the seed the phone uses. */
  const seed = stopSeedFromSnapshot({ stop_id: 's', order_id: 'o', wood_type: 'MEXICAN', wood_pricing: woodPricingFor(std0), snapshot: {} });
  const phone = (n, wood, service, atDoorDump) => {
    const pk = Pricing.packagesForWood(seed.woodPricing.packages, seed.woodPricing.woodCounts, wood);
    return Pricing.serviceTotalCents(Pricing.customTotalCents(n, pk), service, atDoorDump);
  };
  let disagree = [];
  for (const wood of ['NORMAL', 'MEXICAN']) {
    for (const [ordered, service, atDoor] of [['STACKED', 'STACKED', false], ['DUMPED', 'DUMPED', false], ['DUMPED', 'STACKED', false], ['STACKED', 'DUMPED', true]]) {
      for (const n of [1, 7, 19, 20, 21, 40, 59, 60, 61, 69, 70, 71, 110, 150, 159, 160, 161, 179, 180, 181, 190, 209, 210, 211, 400]) {
        const server = priceCountedCustom(std0, ordered, { custom_pieces: n, service, at_door_dump: atDoor, wood_type: wood }, null).amount_due_cents;
        const p = phone(n, wood, service, atDoor);
        if (server !== p) disagree.push({ wood, ordered, service, n, server, phone: p });
      }
    }
  }
  eq('no disagreement over 2 woods x 4 services x 25 counts', disagree, []);
  eq('server: 160 Mexican stacked = $295', priceCountedCustom(std0, 'STACKED', { custom_pieces: 160, wood_type: 'MEXICAN' }).amount_due_cents, 29500);
  eq('server: 210 normal stacked = $295', priceCountedCustom(std0, 'STACKED', { custom_pieces: 210, wood_type: 'NORMAL' }).amount_due_cents, 29500);
  eq('server: 160 Mexican pre-selected dumped = $287.62', priceCountedCustom(std0, 'DUMPED', { custom_pieces: 160, wood_type: 'MEXICAN', service: 'DUMPED' }).amount_due_cents, 28762);
  /* price-calc-1: the seed's secondary Sophomore is 53 (rev 8), so 110 secondary = $109 + 57 x $186/107 = $208.08. */
  eq('server: 110 Mexican stacked = $208.08, 110 normal = $162.14', [priceCountedCustom(std0, 'STACKED', { custom_pieces: 110, wood_type: 'MEXICAN' }).amount_due_cents,
    priceCountedCustom(std0, 'STACKED', { custom_pieces: 110, wood_type: 'NORMAL' }).amount_due_cents], [20808, 16214]);
  eq('no wood said: the stop\'s wood (MEXICAN)', priceCountedCustom(std0, 'STACKED', { custom_pieces: 160 }, 'MEXICAN').amount_due_cents, 29500);
  /* price-calc-1 (owner 2026-11-08 / 11-13): no wood anywhere is SECONDARY, never normal. */
  eq('no wood anywhere: SECONDARY (price-calc-1)', priceCountedCustom(std0, 'STACKED', { custom_pieces: 180 }, null).amount_due_cents,
    Pricing.customTotalCents(180, Pricing.packagesForWood(NORMAL, WC8, 'MEXICAN')));
  eq('  and it says so', priceCountedCustom(std0, 'STACKED', { custom_pieces: 180 }, null).final_wood_type, 'MEXICAN');
  const said = priceCountedCustom(std0, 'STACKED', { custom_pieces: 180, wood_type: 'NORMAL' }, 'MEXICAN');
  eq('the driver\'s word wins over the stop\'s: NORMAL, changed at the door', [said.final_wood_type, said.wood_changed_at_door], ['NORMAL', true]);
}

console.log('\n== 3. junior-equivalents, pieces and the barn count ==');
{
  const mx = forWood(std0, 'MEXICAN');
  eq('a Mexican Junior is one Junior of truck', [juniorEquivalent('JUNIOR', mx), juniorEquivalent('JUNIOR', std0)], [1, 1]);
  eq('a Sophomore is a third either way', [juniorEquivalent('SOPHOMORE', mx), juniorEquivalent('SOPHOMORE', std0)].map((x) => Math.round(x * 1000)), [333, 333]);
  eq('a Senior is 3.1 either way (senior-3-1)', [juniorEquivalent('SENIOR', mx), juniorEquivalent('SENIOR', std0)], [3.1, 3.1]);
  eq('110 Mexican custom pieces = 110/160 JE', juniorEquivalent('CUSTOM', mx, 110), 110 / 160);
  eq('110 normal custom pieces = 110/210 JE', juniorEquivalent('CUSTOM', std0, 110), 110 / 210);
  eq('160 Mexican pieces is exactly one Junior of truck', juniorEquivalent('CUSTOM', mx, 160), 1);
  eq('a counted Mexican Junior is 160 pieces', piecesFor({ package: 'JUNIOR' }, mx), 160);
  eq('  its barn count target is 168 (160 x 1.05)', countTargetPieces(piecesFor({ package: 'JUNIOR' }, mx)), 168);
  eq('a normal Junior: 210 pieces, target 221', [piecesFor({ package: 'JUNIOR' }, std0), countTargetPieces(210)], [210, 221]);
  eq('2 Mexican Sophomores + a Freshman = 126 pieces (53 + 53 + 20)', piecesFor({ items: [{ package: 'SOPHOMORE', quantity: 2 }, { package: 'FRESHMAN', quantity: 1 }] }, mx), 126);
  ok('forWood on a plain standards object (tests, old callers) is the object', forWood({ packages: NORMAL }, 'MEXICAN').packages === NORMAL);
}

console.log('\n== 4. the migration on a production-shaped database ==');
{
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const before = files.filter((f) => f < '0111');
  const mig = files.find((f) => f.startsWith('0111'));
  ok('0111 is the wood migration', mig === '0111_wood_type.sql', mig);
  const upTo = () => { const r = new DatabaseSync(':memory:'); for (const f of before) r.exec(readFileSync(join(ROOT, 'migrations', f), 'utf8')); return r; };
  const rev = (r, n, pk, active) => r.prepare(`INSERT INTO standards_revisions (id, rev, packages_json, dump_discount_bp, better_value_bp,
      senior_sections, recheck_tolerance_bp, note, created_at, created_by, active, driver_hourly_cents)
      VALUES (?, ?, ?, 250, 8500, 3, 1500, 'x', ?, 'test', ?, 1700)`).run('std_' + n, n, JSON.stringify(pk), ts, active);
  const sql = readFileSync(join(ROOT, 'migrations', mig), 'utf8');

  /* Production after 14:40Z on 10/24: rev 1 normal, rev 2 the Mexican stopgap (inactive), rev 3 normal (active).
     rev 3 carries a different Junior price and wage here, so "the ACTIVE row's" is proven, not assumed. */
  const p = upTo();
  const NORMAL3 = JSON.parse(JSON.stringify(NORMAL)); NORMAL3.JUNIOR.price = 305;
  rev(p, 1, NORMAL, 0); rev(p, 2, STOPGAP, 0); rev(p, 3, NORMAL3, 1);
  p.prepare(`UPDATE standards_revisions SET driver_hourly_cents = 1750, dump_discount_bp = 300 WHERE rev = 3`).run();
  p.exec(sql);
  const rows = p.prepare(`SELECT rev, active, packages_json, wood_counts_json, driver_hourly_cents, dump_discount_bp FROM standards_revisions ORDER BY rev`).all();
  eq('four revisions, the new one MAX(rev) + 1 = 4 and the only active one', rows.map((r) => [r.rev, r.active]), [[1, 0], [2, 0], [3, 0], [4, 1]]);
  const r4 = rows[3];
  eq('  rev 4 normal counts 20 / 70 / 210 at the ACTIVE row\'s prices (Junior $305)', (() => { const k = JSON.parse(r4.packages_json);
    return [k.FRESHMAN.count, k.SOPHOMORE.count, k.JUNIOR.count, k.JUNIOR.price, k.SOPHOMORE.price, k.SOPHOMORE.label]; })(), [20, 70, 210, 305, 109, 'Sophomore']);
  eq('  rev 4 Mexican counts 20 / 60 / 180 (0111 is history; rev 7 is a standards save)', JSON.parse(r4.wood_counts_json), WC6);
  eq('  the active row\'s wage and dump rate carry forward', [r4.driver_hourly_cents, r4.dump_discount_bp], [1750, 300]);
  eq('revs 1, 2 and 3 untouched (one list each)', [rows[0].wood_counts_json, JSON.parse(rows[1].packages_json).JUNIOR.count,
    rows[2].wood_counts_json, JSON.parse(rows[2].packages_json).JUNIOR.price], [null, 190, null, 305]);
  eq('NO business default is written (the owner sets Mexican per day)',
    p.prepare(`SELECT COUNT(*) AS n FROM operator_settings WHERE key LIKE 'wood_type%'`).get().n, 0);
  const pdb = d1Over(p);
  const a = await getActiveStandards(pdb);
  eq('  read back: rev 4, normal 210, Mexican 180, Junior $305 for both', [a.rev, a.packages.JUNIOR.count, packagesFor(a, 'MEXICAN').JUNIOR.count,
    packagesFor(a, 'MEXICAN').JUNIOR.price], [4, 210, 180, 305]);
  eq('  180 Mexican pieces on rev 4 = the Junior price $305', priceStop(a, { pkg: 'CUSTOM', customPieces: 180, woodType: 'MEXICAN' }).amount_due_cents, 30500);
  const old = await getStandardsByRev(pdb, 2);
  eq('  a stop stamped rev 2 prices 190 pieces at $295 in either wood (as it did)',
    [priceStop(old, { pkg: 'CUSTOM', customPieces: 190, woodType: 'NORMAL' }).amount_due_cents,
     priceStop(old, { pkg: 'CUSTOM', customPieces: 190, woodType: 'MEXICAN' }).amount_due_cents], [29500, 29500]);
  eq('  and a stop stamped rev 3 prices 210 at $305 in either wood',
    [priceStop(await getStandardsByRev(pdb, 3), { pkg: 'CUSTOM', customPieces: 210, woodType: 'MEXICAN' }).amount_due_cents], [30500]);
  const w = await woodContext(pdb);
  eq('  an order with no wood on a day with no setting is SECONDARY (price-calc-1)', [w.of({ planned_date: DAY }), w.dayInfo(DAY).source], ['MEXICAN', 'FALLBACK']);
  p.exec(sql.slice(sql.indexOf('-- The two-wood revision.')));
  eq('its data steps run again change nothing (only a one-list active revision is upgraded)',
    [p.prepare(`SELECT COUNT(*) AS n FROM standards_revisions`).get().n, p.prepare(`SELECT rev FROM standards_revisions WHERE active = 1`).get().rev], [4, 4]);

  /* The 10/24 morning shape too (rev 2, the stopgap, active): still NORMAL by default, no Mexican default. */
  const m = upTo();
  rev(m, 1, NORMAL, 0); rev(m, 2, STOPGAP, 1);
  m.exec(sql);
  const m3 = m.prepare(`SELECT rev, active, packages_json FROM standards_revisions WHERE active = 1`).get();
  eq('stopgap-active database: rev 3 active with normal 210, and no default written',
    [m3.rev, JSON.parse(m3.packages_json).JUNIOR.count, m.prepare(`SELECT COUNT(*) AS n FROM operator_settings WHERE key = 'wood_type_default'`).get().n], [3, 210, 0]);

  /* A database whose active revision is rev 1 (normal): a two-wood rev 2, no default. */
  const q = upTo();
  rev(q, 1, NORMAL, 1);
  q.exec(sql);
  eq('rev-1 database: rev 2 active with both woods, no default set',
    [q.prepare(`SELECT rev FROM standards_revisions WHERE active = 1`).get().rev,
     !!q.prepare(`SELECT wood_counts_json FROM standards_revisions WHERE rev = 2`).get().wood_counts_json,
     q.prepare(`SELECT COUNT(*) AS n FROM operator_settings WHERE key = 'wood_type_default'`).get().n], [2, true, 0]);
  const f = upTo(); f.exec(sql);
  eq('fresh database: no revision written by the migration', f.prepare(`SELECT COUNT(*) AS n FROM standards_revisions`).get().n, 0);
}

console.log('\n== 5. which wood: the order, else its day, else the default, else NORMAL ==');
{
  const w0 = woodResolver({ default: null, days: new Map() });
  eq('nothing set: SECONDARY (FALLBACK, price-calc-1)', [w0.of({ planned_date: DAY }), w0.dayInfo(DAY).source], ['MEXICAN', 'FALLBACK']);
  eq('  described as "Secondary wood"', w0.describe({ planned_date: DAY }), { wood_type: 'MEXICAN', label: 'Secondary wood', source: 'FALLBACK' });
  const w1 = woodResolver({ default: 'MEXICAN', days: new Map([[DAY2, 'NORMAL']]) });
  eq('default MEXICAN', w1.of({ requested_date: DAY }), 'MEXICAN');
  eq('the day beats the default', w1.of({ requested_date: DAY2 }), 'NORMAL');
  eq('planned date beats requested date', w1.of({ requested_date: DAY, planned_date: DAY2 }), 'NORMAL');
  eq('the order beats the day', w1.of({ wood_type: 'MEXICAN', requested_date: DAY2 }), 'MEXICAN');
  eq('  and says so', w1.describe({ wood_type: 'MEXICAN', requested_date: DAY2 }), { wood_type: 'MEXICAN', label: 'Secondary wood', source: 'ORDER' });

  const g = await call(woodGet, '/api/operator/wood-type?date=' + DAY);
  eq('GET: the day follows the fallback (secondary)', [g.status, g.data.day.wood_type, g.data.day.source], [200, 'MEXICAN', 'FALLBACK']);
  eq('  and names both woods\' Junior', g.data.wood_types.map((t) => [t.wood_type, t.counts.JUNIOR]), [['NORMAL', 210], ['MEXICAN', 160]]);
  const bad = await call(woodPost, '/api/operator/wood-type', { method: 'POST', body: { date: DAY, wood_type: 'OAK' } });
  eq('an unknown wood is refused', bad.status, 400);
  const noAuth = await call(woodPost, '/api/operator/wood-type', { method: 'POST', auth: 'Bearer nope', body: { date: DAY, wood_type: 'MEXICAN' } });
  ok('the Operator only', noAuth.status === 401 || noAuth.status === 403, noAuth.status);
  const set = await call(woodPost, '/api/operator/wood-type', { method: 'POST', body: { date: DAY, wood_type: 'MEXICAN' } });
  eq('POST: Mexican is going out on the day', [set.status, set.data.day.wood_type, set.data.day.source], [200, 'MEXICAN', 'DAY']);
  ok('  audited', !!raw.prepare(`SELECT 1 FROM audit_log WHERE action = 'DAY_WOOD_SET' AND entity_id = ?`).get(DAY));
  const def = await call(woodPost, '/api/operator/wood-type', { method: 'POST', body: { default_wood_type: 'NORMAL' } });
  eq('POST default NORMAL', [def.status, def.data.default_wood_type], [200, 'NORMAL']);
}

/* Orders on DAY (Mexican going out). */
let seqN = 0;
const create = async (items, extra = {}) => {
  const n = ++seqN;
  const r = await call(ordersPost, '/api/operator/orders', { method: 'POST', body: { source_key: 'wt-' + n, customer_name: 'Rowan Wexley ' + n,
    phone: '(555) 010-01' + String(10 + n), address: n + ' Zzlantern Way, Cumming, GA 30040', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items, ...extra } });
  return { ...r, id: r.data && (r.data.order_id || (r.data.order && r.data.order.id)) };
};
const C110 = await create([{ package: 'CUSTOM', quantity: 1, custom_pieces: 110 }], { package: 'CUSTOM', custom_pieces: 110 });
const JR = await create([{ package: 'JUNIOR', quantity: 1 }], { package: 'JUNIOR' });
const CN = await create([{ package: 'CUSTOM', quantity: 1, custom_pieces: 110 }], { package: 'CUSTOM', custom_pieces: 110, wood_type: 'NORMAL' });
{
  ok('three orders created', !!(C110.id && JR.id && CN.id), [C110.data, JR.data, CN.data]);
  eq('a by-hand custom on a Mexican day is priced Mexican (110 pieces)', order(C110.id).amount_due_cents,
    Pricing.customTotalCents(110, Pricing.packagesForWood(NORMAL, WC8, 'MEXICAN')));
  eq('  its wood column stays NULL: it follows its day', order(C110.id).wood_type, null);
  eq('one set NORMAL on the order is priced normal', [order(CN.id).wood_type, order(CN.id).amount_due_cents], ['NORMAL', Pricing.customTotalCents(110, NORMAL)]);
  eq('a Junior is $295 in any wood', order(JR.id).amount_due_cents, 29500);

  const list = await call(ordersList, '/api/operator/orders?date=' + DAY);
  const rows = (list.data && (list.data.orders || list.data.results)) || [];
  const byId = Object.fromEntries(rows.map((o) => [o.id, o]));
  ok('the order list says each order\'s wood', byId[C110.id] && byId[C110.id].wood && byId[C110.id].wood.wood_type === 'MEXICAN' &&
    byId[C110.id].wood.source === 'DAY' && byId[CN.id].wood.source === 'ORDER', rows.map((o) => [o.id, o.wood]));

  const sheet = await call(orderGet, '/api/operator/orders/' + C110.id, { params: { orderId: C110.id } });
  eq('the order sheet: Mexican wood, from its day', [sheet.data.pricing.wood.wood_type, sheet.data.pricing.wood.source], ['MEXICAN', 'DAY']);

  const pv = await call(pricePost, '/api/operator/price', { method: 'POST', body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 160 }],
    service: 'STACKED', order_id: C110.id } });
  eq('the price preview for this order: 160 pieces = $295 (Mexican)', [pv.data.amount_due_cents, pv.data.wood_type], [29500, 'MEXICAN']);
  const pvN = await call(pricePost, '/api/operator/price', { method: 'POST', body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 160 }],
    service: 'STACKED', order_id: C110.id, wood_type: 'NORMAL' } });
  ok('  and with Normal picked on the sheet, less', pvN.data.amount_due_cents < 29500 && pvN.data.wood_type === 'NORMAL', pvN.data);

  const p1 = await call(orderPatch, '/api/operator/orders/' + JR.id, { method: 'PATCH', params: { orderId: JR.id },
    body: { expected_revision: order(JR.id).revision, wood_type: 'normal' } });
  eq('PATCH wood_type NORMAL on one order', [p1.status, order(JR.id).wood_type], [200, 'NORMAL']);
  const p2 = await call(orderPatch, '/api/operator/orders/' + JR.id, { method: 'PATCH', params: { orderId: JR.id },
    body: { expected_revision: order(JR.id).revision, wood_type: null } });
  eq('PATCH null: back to the day\'s wood', [p2.status, order(JR.id).wood_type], [200, null]);
  const p3 = await call(orderPatch, '/api/operator/orders/' + JR.id, { method: 'PATCH', params: { orderId: JR.id },
    body: { expected_revision: order(JR.id).revision, wood_type: 'OAK' } });
  eq('an unknown wood is refused', p3.status, 400);
  ok('the change is recorded as an order change', !!raw.prepare(`SELECT 1 FROM order_changes WHERE order_id = ? AND field = 'wood_type'`).get(JR.id));
}

console.log('\n== 6. approval: the stop carries its wood, packed and priced by it ==');
ins(raw, 'drivers', { id: 'drv_wt', display_name: 'Ezra Quill', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_wt', driver_id: 'drv_wt', capacity_evidence: 'ESTIMATED', capacity_juniors: 4,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_wt_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_wt', driver_id: 'drv_wt', device_token_hash: createHash('sha256').update(TOKEN).digest('hex'), active: 1, created_at: ts });
const stopOf = (oid) => raw.prepare(`SELECT * FROM route_stops WHERE order_id = ?`).get(oid);
{
  const inputs = await loadInputs(db, DAY);
  const by = Object.fromEntries(inputs.orders.map((o) => [o.id, o]));
  eq('the planner input: each order\'s wood', [by[C110.id].wood_effective, by[CN.id].wood_effective, by[JR.id].wood_effective], ['MEXICAN', 'NORMAL', 'MEXICAN']);
  eq('  the Mexican custom is 110/160 of a truck, the normal one 110/210', [by[C110.id].items_je, by[CN.id].items_je], [110 / 160, 110 / 210]);

  const res = await buildCommit(db, { date: DAY, actorId: 'test',
    assignments: [{ driver_id: 'drv_wt', stops: [C110.id, JR.id, CN.id].map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY);
  const s1 = stopOf(C110.id), s2 = stopOf(JR.id), s3 = stopOf(CN.id);
  eq('stops stamped MEXICAN / MEXICAN / NORMAL', [s1.wood_type, s2.wood_type, s3.wood_type], ['MEXICAN', 'MEXICAN', 'NORMAL']);
  eq('  the snapshot says it too', JSON.parse(s1.operational_snapshot_json).wood_type, 'MEXICAN');
  eq('  load JE by wood: 110/160, 1, 110/210', [s1.load_je, s2.load_je, s3.load_je].map((x) => Math.round(x * 1000)),
    [Math.round(110 / 160 * 1000), 1000, Math.round(110 / 210 * 1000)]);
  eq('  the Mexican custom is approved at its Mexican estimate', s1.finalized_amount_cents, order(C110.id).amount_due_cents);
  const r = raw.prepare(`SELECT barn_events_json FROM routes WHERE route_date = ?`).get(DAY);
  const evs = r && r.barn_events_json ? JSON.parse(r.barn_events_json) : [];
  const last = evs.filter((e) => e.count === 'COUNT').pop();
  eq('  the counted load is in real pieces: ceil((110 Mexican + a 160 Mexican Junior + 110 normal) x 1.05) = 399', last && last.count_target_pieces,
    countTargetPieces(110 + 160 + 110));
}

console.log('\n== 7. the driver: the route, the seed, the price at the door ==');
let routeStops;
{
  const r = await routeCurrent({ request: new Request('https://hsf.test/api/driver/route/current?date=' + DAY,
    { headers: { Authorization: 'Bearer ' + TOKEN } }), env, params: {}, waitUntil: () => {} });
  const data = await r.json();
  eq('the route is served', r.status, 200);
  routeStops = Object.fromEntries(data.stops.map((s) => [s.order_id, s]));
  const st = routeStops[C110.id];
  eq('a stop carries its wood', [st.wood_type, routeStops[CN.id].wood_type], ['MEXICAN', 'NORMAL']);
  eq('  and its revision\'s packages + wood counts', [st.wood_pricing.packages.JUNIOR.count, st.wood_pricing.wood_counts.MEXICAN.JUNIOR.count,
    st.wood_pricing.wood_matters], [210, 160, true]);
  const withheld = data.stops.find((s) => s.detail_withheld);
  if (withheld) ok('  a withheld stop carries them too (the barn count reads every stop)', !!withheld.wood_pricing && !!withheld.wood_type, withheld);
  const seed = stopSeedFromSnapshot(st);
  eq('the seed: woodType + woodPricing', [seed.woodType, seed.woodPricing.packages.JUNIOR.count, seed.woodPricing.woodCounts.MEXICAN.JUNIOR.count, seed.woodPricing.woodMatters],
    ['MEXICAN', 210, 160, true]);
  eq('an older server (no wood fields): nothing', [stopSeedFromSnapshot({ snapshot: {} }).woodType, stopSeedFromSnapshot({ snapshot: {} }).woodPricing], ['', null]);
  const at = (wood) => Pricing.customTotalCents(160, Pricing.packagesForWood(seed.woodPricing.packages, seed.woodPricing.woodCounts, wood));
  eq('choosing the wood changes the price on the phone: 160 Mexican $295, 160 normal less', [at('MEXICAN'), at('NORMAL') < 29500], [29500, true]);

  const ev = async (events) => {
    const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) });
    const res = await eventsPost({ request, env, params: {}, waitUntil: () => {} });
    return { status: res.status, data: await res.json() };
  };
  const now = new Date().toISOString();
  /* The driver said NORMAL at the door on the Mexican custom, and counted 160. */
  const d1 = await ev([{ event_id: 'ev_wt_1', route_stop_id: st.stop_id, event_type: 'DELIVERED', client_created_at: now,
    payload: { pieces: 160, custom_pieces: 160, service: 'STACKED', at_door_dump: false, wood_type: 'NORMAL', counted_loads: 1, at: now } }]);
  ok('the count is accepted', d1.status === 200 && d1.data.results[0].ok, d1.data);
  const after = stopOf(C110.id);
  eq('the server priced it with the wood he said (NORMAL): the phone\'s number', after.finalized_amount_cents, at('NORMAL'));
  eq('  and the stop now remembers NORMAL', after.wood_type, 'NORMAL');
  eq('  the order\'s amount follows', order(C110.id).amount_due_cents, at('NORMAL'));

  /* The normal-wood custom: an older phone sends no wood; the stop's own wood (NORMAL) prices it. */
  const st3 = routeStops[CN.id];
  const d2 = await ev([{ event_id: 'ev_wt_2', route_stop_id: st3.stop_id, event_type: 'DELIVERED', client_created_at: now,
    payload: { pieces: 210, custom_pieces: 210, service: 'STACKED', at_door_dump: false, counted_loads: 1, at: now } }]);
  ok('accepted', d2.status === 200 && d2.data.results[0].ok, d2.data);
  eq('no wood in the payload: the stop\'s (NORMAL), 210 = $295', stopOf(CN.id).finalized_amount_cents, 29500);

  /* A Mexican-stamped stop counted with no wood said: Mexican. */
  raw.prepare(`UPDATE route_stops SET wood_type = 'MEXICAN' WHERE id = ?`).run(st3.stop_id);
  const d3 = await ev([{ event_id: 'ev_wt_3', route_stop_id: st3.stop_id, event_type: 'CORRECTION', client_created_at: now,
    payload: { custom_pieces: 160, service: 'STACKED', at_door_dump: false } }]);
  ok('accepted', d3.status === 200 && d3.data.results[0].ok, d3.data);
  eq('server finalize uses the stop\'s wood: 160 Mexican = $295', stopOf(CN.id).finalized_amount_cents, 29500);

  /* The payment check uses the same number: collecting the phone's figure raises no mismatch. */
  const d4 = await ev([{ event_id: 'ev_wt_4', route_stop_id: st.stop_id, event_type: 'PAYMENT', client_created_at: now,
    payload: { method: 'CASH', verified_amount_cents: at('NORMAL'), tip_cents: 0, due_cents: at('NORMAL'), custom_pieces: 160,
      service: 'STACKED', at_door_dump: false, wood_type: 'NORMAL' } }]);
  ok('payment accepted', d4.status === 200 && d4.data.results[0].ok, d4.data);
  ok('  no PAYMENT_MISMATCH for collecting what the phone said', !raw.prepare(
    `SELECT 1 FROM exceptions WHERE route_stop_id = ? AND type = 'PAYMENT_MISMATCH'`).get(st.stop_id));
}

console.log('\n== 7b. wood-early-1: the wood said at the door on a package, and who to call about it ==');
{
  const ev = async (events) => {
    const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) });
    const res = await eventsPost({ request, env, params: {}, waitUntil: () => {} });
    return { status: res.status, data: await res.json() };
  };
  const route = async () => (await routeCurrent({ request: new Request('https://hsf.test/api/driver/route/current?date=' + DAY,
    { headers: { Authorization: 'Bearer ' + TOKEN } }), env, params: {}, waitUntil: () => {} })).json();
  eq('Bray has not saved his number: owner_contact { Bray, null }', (await route()).route.owner_contact, { name: 'Bray', phone: null });
  raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('owners', ?, ?, 'BRAY')
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`).run(JSON.stringify({ bray_phone: '555-010-0199', lyle_phone: null }), ts);
  eq('  saved in the Operator: the route sends it (never a shipped file)', (await route()).route.owner_contact, { name: 'Bray', phone: '555-010-0199' });
  raw.prepare(`UPDATE operator_settings SET value_json = 'not json' WHERE key = 'owners'`).run();
  eq('  a corrupted setting: null, the route still served', (await route()).route.owner_contact, { name: 'Bray', phone: null });

  const jr = routeStops[JR.id];
  const now = new Date().toISOString();
  eq('the Junior was stamped MEXICAN by approval', stopOf(JR.id).wood_type, 'MEXICAN');
  const old = await ev([{ event_id: 'ev_we_0', route_stop_id: jr.stop_id, event_type: 'DELIVERED', client_created_at: now,
    payload: { pieces: 205, pkg: 'Junior', service: 'STACKED', wood_type: 'NORMAL', counted_loads: 1, at: now } }]);
  ok('an older phone (no wood_said) is accepted', old.status === 200 && old.data.results[0].ok, old.data);
  eq('  and changes nothing on a package stop', [stopOf(JR.id).wood_type, stopOf(JR.id).wood_source || null], ['MEXICAN', null]);
  const d = await ev([{ event_id: 'ev_we_1', route_stop_id: jr.stop_id, event_type: 'COMPLETE', client_created_at: now,
    payload: { pkg: 'Junior', service: 'STACKED', pieces: 208, custom_pieces: null, wood_type: 'NORMAL', wood_said: 'DOOR',
      issue: 'NONE', completed_at: now } }]);
  ok('the door answer on COMPLETE is accepted', d.status === 200 && d.data.results[0].ok, d.data);
  const after = stopOf(JR.id);
  eq('  the package stop remembers the wood he stacked, said at the door', [after.wood_type, after.wood_source, !!after.wood_said_at], ['NORMAL', 'DOOR', true]);
  eq('  the package price does not move with the wood', order(JR.id).amount_due_cents, 29500);
  const bad = await ev([{ event_id: 'ev_we_2', route_stop_id: jr.stop_id, event_type: 'DELIVERED', client_created_at: now,
    payload: { pieces: 208, pkg: 'Junior', service: 'STACKED', wood_type: 'OAK', wood_said: 'DOOR', counted_loads: 1, at: now } }]);
  ok('  a wood that is not one of the two is accepted and ignored', bad.status === 200 && stopOf(JR.id).wood_type === 'NORMAL', bad.data);
}

console.log('\n== 8. nothing changes for orders with no wood, and for stops on a one-list revision ==');
{
  const plain = freshDb();
  const s = await getActiveStandards(plain.db);
  const w = await woodContext(plain.db);
  /* price-calc-1 (owner 2026-11-08: "It should always be secondary"): no wood anywhere is SECONDARY, and an order with
     no wood is priced exactly like one set to secondary wood. It was NORMAL here until 11/13. */
  eq('no setting anywhere: every order is SECONDARY', w.of({ requested_date: DAY }), 'MEXICAN');
  for (const n of [20, 60, 110, 180, 190, 210, 300]) {
    const a = priceStop(s, { pkg: 'CUSTOM', customPieces: n, service: 'STACKED' }).amount_due_cents;
    const b = priceStop(s, { pkg: 'CUSTOM', customPieces: n, service: 'STACKED', woodType: w.of({}) }).amount_due_cents;
    const sec = priceStop(s, { pkg: 'CUSTOM', customPieces: n, service: 'STACKED', woodType: 'MEXICAN' }).amount_due_cents;
    const curve = Pricing.customTotalCents(n, Pricing.packagesForWood(NORMAL, WC8, 'MEXICAN'));
    ok('  ' + n + ' pieces: no wood = secondary wood = the secondary curve', a === b && b === sec && sec === curve, [a, b, sec, curve]);
  }
  eq('the input hash gains no wood line until a wood is set', hashPartForDay(w, DAY), null);
  const h1 = await computeInputHash(plain.db, DAY);
  const h2 = await computeInputHash(plain.db, DAY);
  eq('  and is stable', h1, h2);
  plain.raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at) VALUES ('wood_type:' || ?, '"MEXICAN"', ?)`).run(DAY, ts);
  ok('setting the day\'s wood makes an open plan stale', (await computeInputHash(plain.db, DAY)) !== h1);

  /* A stop approved on the stopgap revision (one list): the wood changes nothing, the phone asks nothing. */
  const legacy = { rev: 2, packages: STOPGAP, woodCounts: null };
  eq('a one-list revision: Mexican and normal price 190 the same', [priceStop(legacy, { pkg: 'CUSTOM', customPieces: 190, woodType: 'MEXICAN' }).amount_due_cents,
    priceStop(legacy, { pkg: 'CUSTOM', customPieces: 190, woodType: 'NORMAL' }).amount_due_cents], [29500, 29500]);
  eq('  wood_matters false on its route payload, so the phone shows no wood question', woodPricingFor(legacy).wood_matters, false);
  eq('  and its JE is what it was (110/190)', juniorEquivalent('CUSTOM', forWood(legacy, 'NORMAL'), 110), 110 / 190);
}

console.log('\n== 8b. the standards screen and a price edit keep both woods ==');
{
  const d = deriveStandards(await getActiveStandards(db));
  eq('the screen shows both woods\' counts', d.wood_types.map((t) => [t.wood_type, t.counts.JUNIOR, t.counts.SOPHOMORE]), [['NORMAL', 210, 70], ['MEXICAN', 160, 53]]);
  eq('  and the curve ends at $295 for each Junior', d.wood_types.map((t) => t.custom_curve[t.custom_curve.length - 1].total_cents), [29500, 29500]);
  const saved = await saveStandards(db, { JUNIOR: { price: 305 } }, { id: 'test' });
  eq('a Junior price edit reaches both woods and keeps the Mexican counts', [saved.packages.JUNIOR.price, packagesFor(saved, 'MEXICAN').JUNIOR.count,
    packagesFor(saved, 'MEXICAN').JUNIOR.price], [305, 160, 305]);
  const mx = await saveStandards(db, { MEXICAN: { SOPHOMORE: { count: 64 } } }, { id: 'test' });
  eq('a Mexican count edit', packagesFor(mx, 'MEXICAN').SOPHOMORE.count, 64);
  let threw = null;
  try { await saveStandards(db, { MEXICAN: { SOPHOMORE: { count: 200 } } }, { id: 'test' }); } catch (e) { threw = e.message; }
  ok('  secondary wood counts must increase', /Secondary wood counts must increase/.test(String(threw)), threw);
}

console.log('\n== 9. the phone source ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('stdPk prices through Pricing.packagesForWood with the stop\'s woodPricing', /function stdPk\(s\)[\s\S]{0,300}Pricing\.packagesForWood\(s\.woodPricing\.packages, s\.woodPricing\.woodCounts \|\| null, stopWood\(s\) \|\| DEFAULT_WOOD\)/.test(app) &&
    /var DEFAULT_WOOD = \(Pricing && Pricing\.DEFAULT_WOOD_TYPE\) \|\| 'MEXICAN';/.test(app));
  /* pay-wood-1 (owner 2026-10-25): the wood is asked AFTER the final count and BEFORE the total, never before the count. */
  ok('the count page asks the wood after "Customer said stop", on a custom stop', /function rdCountPage\(s\) \{\s*if \(woodAskDue\(s\)\) return rdWoodPage\(s\);/.test(app));
  ok('  "Which wood did you stack?" with two big buttons, Normal wood / Secondary wood', /Which wood did you stack\?/.test(app) && /'rd-wood'/.test(app) &&
    /MEXICAN: 'Secondary wood'/.test(app) && !/'Mexican wood'/.test(app));
  ok('  only on a custom stop whose revision knows both woods, once the count is in and nothing is final',
    /s\.pkg === 'CUSTOM' && stopWoodMatters\(s\) && !!f\.woodAsk && !f\.customFinal/.test(app));
  ok('  "Customer said stop" asks it instead of finishing; the answer finishes the count',
    /if \(s\.pkg === 'CUSTOM' && stopWoodMatters\(s\)\) \{[\s\S]{0,200}f\.woodAsk = true;/.test(app) &&
    /if \(f\.woodAsk && s\.pkg === 'CUSTOM' && rdCountTotal\(s\) > 0\) rdFinishCount\(s,/.test(app));
  /* wood-early-1 (owner 2026-10-26): the wood is asked at the door, before the stacking, and every target follows it. */
  ok('wood-early-1: "Which wood are you stacking?" is a page right after I\'m parked, before the door',
    /Which wood are you stacking\?/.test(app) && /if \(woodDoorApplies\(s\)\) seq\.push\('wood'\);/.test(app) &&
    /s\.flow\.step = woodDoorApplies\(s\) && !woodNorm\(s\.flow\.woodDoor\) \? 'wood'/.test(app));
  ok('  stopWood follows the door answer (custom after-count answer first)', /if \(s\.flow && woodNorm\(s\.flow\.woodDoor\)\) return woodNorm\(s\.flow\.woodDoor\);/.test(app));
  ok('  the count page asks it first if a stop reached the count without it', /if \(woodDoorDue\(s\)\) return rdWoodDoorPage\(s\);/.test(app));
  ok('  "Not sure which wood? Call Bray." from the route\'s owner contact, no number in the file',
    /Not sure which wood\? Call Bray\./.test(app) && /routeShape\(\)\.ownerContact/.test(app));
  eq('  DELIVERED (x2) and COMPLETE say when the wood was said at the door', (app.match(/wood_said: s\.flow && woodNorm\(s\.flow\.woodDoor\) \? 'DOOR' : null/g) || []).length, 3);
  const n = (app.match(/wood_type: stopWood\(s\) \|\| null/g) || []).length;
  eq('DELIVERED (x2), PAYMENT and COMPLETE carry wood_type', n, 4);
  ok('Driver 4.49.0 (wood-at-barn-1, hotfix-stop-card-1, route-merge-fix-1, driver-flow-next-1, pay-wood-1, wood-early-1, cash-first-1, order-photos-1 and wood-160-1 follow)', /var APP_BUILD = 'Driver build 4\.49\.0'/.test(app));
  ok('hsf-driver-v126', /self\.HSF_CACHE = 'hsf-driver-v126'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')));
  ok('Operator 5.0H.185.0 (planner-fit-1, order-photos-1 and rc-1103 follow), driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1', /OPERATOR_BUILD = 'Operator 5\.0H\.185\.0'/.test(readFileSync(join(ROOT, 'operator/operator.js'), 'utf8')));
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('Operator: the day control and the order sheet picker', /data-act="wood-day"/.test(op) && /woodSelectHtml\('o_wood'/.test(op));
}

console.log('\n== 10. Practice and the Help custom counter ask the wood too (wood-practice-1) ==');
{
  /* Owner, Fri 2026-10-30, training a new driver: "no way to choose the wood" in Practice or in Help's custom counter.
     Both build on the phone with no server woodPricing, so stopWoodMatters was false and the wood was never asked. */
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const ctx = {}; ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx);
  const SOP = ctx.window.HSF;
  eq('the phone\'s built-in secondary counts are the server\'s DEFAULT_WOOD_COUNTS (160 / 53 / 20)',
    JSON.parse(JSON.stringify(SOP.WOOD_COUNT_DEFAULTS)), DEFAULT_WOOD_COUNTS);
  /* What phoneWoodPricing returns with no route on the phone: this phone's packages + the built-in counts. */
  const pk = JSON.parse(JSON.stringify(SOP.PACKAGE_DEFAULTS));
  const wc = JSON.parse(JSON.stringify(SOP.WOOD_COUNT_DEFAULTS));
  ok('  with them the wood matters on the phone\'s own packages', Pricing.woodMatters(pk, wc) === true);
  const sec = Pricing.packagesForWood(pk, wc, 'MEXICAN'), nor = Pricing.packagesForWood(pk, wc, 'NORMAL');
  eq('  Secondary 160 / 53 / 20, Normal 210 / 70 / 20', [sec.JUNIOR.count, sec.SOPHOMORE.count, sec.FRESHMAN.count, nor.JUNIOR.count, nor.SOPHOMORE.count, nor.FRESHMAN.count],
    [160, 53, 20, 210, 70, 20]);
  /* price-change-1 (owner 2026-11-09): the phone's own list is the new one, $345 a Junior; the server's fresh-database
     seed stays production's rev 1 ($295), and a real stop always brings its own revision. */
  eq('  the phone\'s own list is the 11/9 list ($49 / $145 / $345)', [pk.FRESHMAN.price, pk.SOPHOMORE.price, pk.JUNIOR.price], [49, 145, 345]);
  eq('  the counter\'s total follows the wood: 160 secondary = a Junior ($345), 160 normal is less', [Pricing.customTotalCents(160, sec), Pricing.customTotalCents(160, nor) < 34500], [34500, true]);
  eq('  and the server prices a counted custom the same, both woods', [Pricing.customTotalCents(150, sec), Pricing.customTotalCents(150, nor)],
    [Pricing.customTotalCents(150, packagesFor({ packages: pk, woodCounts: DEFAULT_WOOD_COUNTS }, 'MEXICAN')),
      Pricing.customTotalCents(150, packagesFor({ packages: pk, woodCounts: DEFAULT_WOOD_COUNTS }, 'NORMAL'))]);
  /* price-calc-1: the newest list wins: HSF's active revision (settings.liveStandards), a route stop only when it is newer,
     else the shipped list as SOP.STANDARDS_SHIPPED_REV; an older route on the phone never wins. */
  ok('phoneWoodPricing: the shipped list as its revision, HSF\'s active revision over it, a real stop only when newer',
    /function phoneWoodPricing\(\) \{[\s\S]{0,200}SOP\.WOOD_COUNT_DEFAULTS[\s\S]{0,300}SOP\.STANDARDS_SHIPPED_REV[\s\S]{0,300}settings\.liveStandards[\s\S]{0,400}realShift && realShift\.stops[\s\S]{0,120}stopWoodMatters\(s\) && Number\(s\.woodPricing\.rev\) > Number\(best\.rev\)/.test(app));
  ok('every Practice stop (pStop) gets that woodPricing and a SECONDARY order wood (price-calc-1), so the real wood steps apply',
    /function pStop\(cfg\) \{[\s\S]{0,500}if \(!st\.woodPricing\) st\.woodPricing = phoneWoodPricing\(\);[\s\S]{0,160}if \(!st\.woodType\) st\.woodType = DEFAULT_WOOD;/.test(app));
  ok('  the door page and the counter share one wood-button builder (woodChoiceHtml)',
    /woodChoiceHtml\('door', lit, 'rd-wood-door'/.test(app) && /woodChoiceHtml\('calc', wood, 'calc-wood'/.test(app));
  /* price-calc-1 (owner 2026-11-13): the counter starts on SECONDARY and shows its total at once; he can switch. */
  ok('the Help custom counter: "Which wood are you stacking?", Secondary unless switched, priced on that wood\'s curve, Call Bray',
    /Screens\.calculator = function \(\) \{\s*var wp = phoneWoodPricing\(\);\s*var wood = wp\.woodMatters \? \(woodNorm\(shift\.calcWood\) \|\| DEFAULT_WOOD\) : 'NORMAL';\s*var p = Pricing\.packagesForWood\(wp\.packages, wp\.woodCounts \|\| null, wood\);/.test(app) &&
    /data-wood-calc="1">Which wood are you stacking\?/.test(app) && /customTotalCentsNow\(count, p\)/.test(app) &&
    !/data-calc-needs-wood/.test(app) &&
    /'calc-wood': function \(d\) \{[\s\S]{0,120}shift\.calcWood = v;/.test(app) &&
    /woodChoiceHtml\('calc'[\s\S]{0,300}woodCallHtml\(\)/.test(app));
  ok('  the counter\'s wood is kept on the shift (calcWood); blank means secondary', /calcWood: '',/.test(app));
  ok('  never "Mexican" on screen', !/'Mexican wood'|>Mexican/.test(app));
}

console.log('\n== 11. rev 7 on production: the exact standards POST that makes the secondary Junior 160 (wood-160-1) ==');
{
  /* Production 11/1: rev 6 active = normal 20/70/210 @ $39/$109/$295, secondary 20/60/180, dump 2.5%, Better Value 85%,
     recheck 15%, Senior 3, wage $16. The change is DATA: one POST /api/operator/standards, never a migration. */
  const w = freshDb();
  const wenv = { HSF_DB: w.db, HSF_OPERATOR_TOKEN: 'test-admin' };
  const post = async (body) => { const r = await standardsPost({ request: new Request('https://hsf.test/api/operator/standards', {
    method: 'POST', headers: { Authorization: 'Bearer test-admin', 'Content-Type': 'application/json' },
    body: JSON.stringify(body) }), env: wenv, params: {}, waitUntil: () => {} }); return { status: r.status, data: await r.json() }; };
  await getActiveStandards(w.db);
  /* The fresh seed is rev 8's 53 now (price-calc-1); rev 6 is written as it was, Sophomore 60. */
  const r6 = await saveStandards(w.db, { MEXICAN: { JUNIOR: { count: 180 }, SOPHOMORE: { count: 60 } }, note: 'rev 6 shape' }, { id: 'test' });
  eq('the rev-6 shape: secondary 20 / 60 / 180', ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].map((k) => packagesFor(r6, 'MEXICAN')[k].count), [20, 60, 180]);
  const res = await post({ MEXICAN: { JUNIOR: { count: 160 } },
    note: 'OWNER 11/1: secondary (Mexican) wood Junior is 160 pieces (Sophomore 60, Freshman 20 unchanged). Normal unchanged 210/70/20; prices unchanged.' });
  eq('POST { MEXICAN: { JUNIOR: { count: 160 } }, note } is the next revision', [res.status, res.data.standards && res.data.standards.rev], [200, r6.rev + 1]);
  const st = res.data.standards;
  eq('  secondary 20 / 60 / 160, normal 20 / 70 / 210', st.wood_types.map((t) => [t.wood_type, t.counts.FRESHMAN, t.counts.SOPHOMORE, t.counts.JUNIOR]),
    [['NORMAL', 20, 70, 210], ['MEXICAN', 20, 60, 160]]);
  eq('  prices, dump, Better Value, recheck, Senior unchanged', [st.inputs.FRESHMAN.price, st.inputs.SOPHOMORE.price, st.inputs.JUNIOR.price,
    st.inputs.dump_discount_percent, st.inputs.better_value_percent, st.inputs.recheck_tolerance_percent, st.inputs.senior_sections], [39, 109, 295, 2.5, 85, 15, 3]);
  eq('  the wage carries forward', w.raw.prepare(`SELECT driver_hourly_cents AS c FROM standards_revisions WHERE active = 1`).get().c,
    w.raw.prepare(`SELECT driver_hourly_cents AS c FROM standards_revisions WHERE rev = ?`).get(r6.rev).c);
  eq('  the secondary curve ends at $295 at 160', st.wood_types[1].custom_curve.map((c) => [c.count, c.total_cents]).pop(), [160, 29500]);
  const old = await getStandardsByRev(w.db, r6.rev);
  eq('  a stop stamped rev 6 still prices 180 secondary pieces at $295', priceStop(old, { pkg: 'CUSTOM', customPieces: 180, woodType: 'MEXICAN' }).amount_due_cents, 29500);
  /* What the Operator's standards screen sends (every input, as strings) gives the same numbers. */
  const screen = await post({ note: 'Operator edit from the Operator app',
    FRESHMAN: { count: '20', price: '39' }, SOPHOMORE: { count: '70', price: '109' }, JUNIOR: { count: '210', price: '295' },
    MEXICAN: { FRESHMAN: { count: '20' }, SOPHOMORE: { count: '60' }, JUNIOR: { count: '160' } },
    dump_discount_percent: '2.5', better_value_percent: '85', recheck_tolerance_percent: '15' });
  eq('  the screen\'s full body (strings) makes the same numbers', [screen.status, screen.data.standards.inputs.MEXICAN, screen.data.standards.inputs.JUNIOR],
    [200, { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 60 }, JUNIOR: { count: 160 } }, { count: 210, price: 295 }]);
  const bad = await post({ MEXICAN: { SOPHOMORE: { count: 160 } } });
  eq('  refused: secondary counts must increase (Sophomore 160 is not under Junior 160)', bad.status, 400);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
