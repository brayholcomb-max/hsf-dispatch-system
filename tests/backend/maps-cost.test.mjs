/* WHAT THE ROAD MATRIX COSTS (maps-cost-1, 2026-11-07).
 *
 * Google's $25 budget alert hit 100% on 11/6. Almost all of it was Compute Route Matrix Essentials
 * ($5 per 1,000 elements past 10,000 free a month); Saturday 11/7 alone was about $50-80. Four
 * defects bought the same roads again and again:
 *   1. one missing leg bought the whole N x N grid;
 *   2. a leg past its 30 days was refetched and the answer thrown away (ON CONFLICT DO NOTHING), so
 *      it stayed expired and every plan bought the grid again;
 *   3. an answer with one unroutable house was discarded whole, then bought again next plan;
 *   4. the rolling repair asked from each truck's exact fix (a new place every metre), named
 *      customers by pin while the plan named them by address, and named the barn by address while
 *      the plan used its pin; and its truck legs, being "planning input", made the sent day look
 *      changed, which re-ran the automatic repair on the next open, which bought them again.
 * And nothing measured any of it.
 *
 * Memory tier: every migration on node:sqlite, so the upsert, the unique index, the planning
 * triggers and the input hash are the real ones. Google is a stub that counts every element it is
 * billed for, which is the number that matters.
 *
 *   node tests/backend/maps-cost.test.mjs      (pure: no server)
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import * as geo from '../../functions/_lib/geo-adapter.mjs';
import { matrixKeyFor, gpsPoint } from '../../functions/_lib/geo-provider.mjs';
import { computeInputHash } from '../../functions/_lib/day-commit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const LIVE = { HSF_MAPS_API_KEY: 'stubbed-in-this-suite', HSF_MAPS_ENABLED: 'true' };

/* A Google that answers the rectangle it is asked, with a deterministic road time per pair, and
   counts what it bills (origins x destinations, a point to itself included, as Google does). */
function google({ unroutable = () => false, fail = false } = {}) {
  const g = { calls: 0, billed: 0, rects: [] };
  const name = (w) => JSON.stringify(w.waypoint);
  const mins = (a, b) => 5 + ((a + '>' + b).split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 30);
  g.fetch = async (url, init) => {
    g.calls++;
    if (fail) return { ok: false, status: 503, text: async () => 'unavailable' };
    const body = JSON.parse(init.body);
    g.billed += body.origins.length * body.destinations.length;
    g.rects.push([body.origins.length, body.destinations.length]);
    const out = [];
    body.origins.forEach((o, i) => body.destinations.forEach((d, j) => {
      const a = name(o), b = name(d);
      if (a === b) return;
      if (unroutable(a, b)) { out.push({ originIndex: i, destinationIndex: j, condition: 'ROUTE_NOT_FOUND' }); return; }
      out.push({ originIndex: i, destinationIndex: j, condition: 'ROUTE_EXISTS',
        duration: (mins(a, b) * 60) + 's', distanceMeters: mins(a, b) * 800 });
    }));
    return { ok: true, json: async () => out };
  };
  return g;
}

const BARN = { address: '1 Barn Rd, Ball Ground, GA 30107', latitude: 34.33811, longitude: -84.37663 };
const customers = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ address: (100 + from + i) + ' Zzoak Ln, Cumming, GA 30040' }));
const day = (n) => [BARN, ...customers(n)];
const rows = (raw, where = '1=1') => raw.prepare(`SELECT * FROM travel_matrix_cache WHERE ${where}`).all();
const revision = (raw) => Number(raw.prepare(`SELECT revision FROM planning_authority WHERE data_mode = 'PRODUCTION'`).get()?.revision || 0);

console.log('\n== 1. a new day buys its grid once, in one request; opening it again is free ==');
{
  const { raw, db } = freshDb();
  const g = google();
  const first = await geo.computeTravelMatrix(LIVE, db, day(17), { fetchImpl: g.fetch, screen: 'plan', date: '2030-01-05' });
  eq('a fresh 17-order Saturday is real road data', first.basis, 'REAL_ROAD_DATA');
  eq('  bought as one 18 x 18 request (nothing on file yet)', g.rects, [[18, 18]]);
  eq('  324 elements, as before', first.elements_billed, 324);
  for (let i = 0; i < 5; i++) await geo.computeTravelMatrix(LIVE, db, day(17), { fetchImpl: g.fetch, screen: 'plan' });
  eq('five more opens cost nothing', g.billed, 324);
  eq('  and every leg is one row', rows(raw).length, 18 * 17);
}

console.log('\n== 2. a new order buys only its own legs ==');
{
  const { db } = freshDb();
  const g = google();
  await geo.computeTravelMatrix(LIVE, db, day(17), { fetchImpl: g.fetch });
  const before = g.billed;
  const plus = await geo.computeTravelMatrix(LIVE, db, day(18), { fetchImpl: g.fetch });
  eq('one new order on a planned day', plus.ok, true);
  eq('  is 36 elements (the new house to the 18 and the 18 to it), not 361', g.billed - before, 36);
  eq('  in two requests', g.rects.slice(1).map(String).sort(), ['1,18', '18,1']);
  eq('  and the 306 legs on file are reused', plus.elements_cached, 306);
  /* Moving an order to another day and back, or a phone number edit: nothing new to buy. */
  await geo.computeTravelMatrix(LIVE, db, day(18), { fetchImpl: g.fetch });
  eq('  asked again, free', g.billed - before, 36);
}

console.log('\n== 3. an expired leg is REFRESHED, not thrown away (was ON CONFLICT DO NOTHING) ==');
{
  const { raw, db } = freshDb();
  const g = google();
  await geo.computeTravelMatrix(LIVE, db, day(5), { fetchImpl: g.fetch });
  /* Age the barn's legs past Google's 30 days. */
  const barnKey = matrixKeyFor(BARN);
  raw.prepare(`UPDATE travel_matrix_cache SET expires_at = '2020-01-01T00:00:00.000Z' WHERE origin_key = ? OR dest_key = ?`).run(barnKey, barnKey);
  const before = g.billed;
  const again = await geo.computeTravelMatrix(LIVE, db, day(5), { fetchImpl: g.fetch });
  eq('the day is road data again', again.basis, 'REAL_ROAD_DATA');
  eq('  buying only the 10 expired barn legs, not the 36-element grid', g.billed - before, 10);
  const barnRows = rows(raw, `origin_key = '${barnKey}' OR dest_key = '${barnKey}'`);
  ok('  and the new answers REPLACE the expired rows (a new expiry on every one)',
    barnRows.length === 10 && barnRows.every((r) => r.expires_at > new Date().toISOString()), barnRows.map((r) => r.expires_at));
  eq('  still one row per leg', rows(raw).length, 30);
  await geo.computeTravelMatrix(LIVE, db, day(5), { fetchImpl: g.fetch });
  eq('  so the next open is free (it bought the grid every time before)', g.billed - before, 10);
  const src = read('functions/_lib/geo-adapter.mjs');
  ok('the write is an upsert of duration, distance, status, created_at and expires_at',
    /ON CONFLICT \(origin_key, dest_key, departure_bucket, provider\) DO UPDATE SET\s+duration_seconds = excluded\.duration_seconds, distance_meters = excluded\.distance_meters,\s+status = excluded\.status, created_at = excluded\.created_at, expires_at = excluded\.expires_at/.test(src));
  ok('  and DO NOTHING is gone from the matrix write', !/travel_matrix_cache[\s\S]{0,400}ON CONFLICT DO NOTHING/.test(src));
}

console.log('\n== 4. a partly unroutable answer keeps every good leg and records the "no road" ==');
{
  const { raw, db } = freshDb();
  const bad = customers(1, 50)[0];
  const badWp = JSON.stringify({ address: bad.address });
  const g = google({ unroutable: (a, b) => a === badWp || b === badWp });
  const pts = [...day(4), bad];
  const r = await geo.computeTravelMatrix(LIVE, db, pts, { fetchImpl: g.fetch, screen: 'plan' });
  eq('the plan still fails closed (half real is not road data)', [r.ok, r.status, r.falls_back_to], [false, 'INCOMPLETE', 'ESTIMATED']);
  eq('  but the 20 good legs were kept', r.kept_legs, 20);
  eq('  and the 10 legs to and from the bad house are recorded as no road', r.unroutable_legs, 10);
  const un = rows(raw, `status = 'UNROUTABLE'`);
  ok('  recorded for a day, not thirty', un.length === 10 && un.every((x) => Date.parse(x.expires_at) - Date.now() < 25 * 3600000), un.map((x) => x.expires_at));
  const before = g.billed;
  const again = await geo.computeTravelMatrix(LIVE, db, pts, { fetchImpl: g.fetch });
  eq('the next plan buys nothing (it bought all 25 again before)', g.billed - before, 0);
  eq('  and says why there is no road matrix', [again.status, again.called_provider], ['INCOMPLETE', false]);
  /* The address is fixed: a new key, so only its legs are bought. */
  const fixed = await geo.computeTravelMatrix(LIVE, db, [...day(4), customers(1, 60)[0]], { fetchImpl: g.fetch });
  eq('a corrected address buys only its own 10 legs', [fixed.ok, g.billed - before], [true, 10]);
}

console.log('\n== 5. trucks: a ~100 m cell, origins only, never a planning input ==');
{
  const { raw, db } = freshDb();
  const g = google();
  await geo.computeTravelMatrix(LIVE, db, day(6), { fetchImpl: g.fetch });
  eq('a fix snaps to three decimals', gpsPoint(34.2412345, -84.1398765), { latitude: 34.241, longitude: -84.14, gps: true });
  eq('  with its own key', matrixKeyFor(gpsPoint(34.2412345, -84.1398765)), 'gps:34.241,-84.140');
  eq('  and a fix 30 m away is the same point', matrixKeyFor(gpsPoint(34.2414, -84.1401)), 'gps:34.241,-84.140');
  ok('  a stop or the barn with coordinates keeps its five-decimal key', matrixKeyFor({ latitude: 34.2412345, longitude: -84.1398765 }) === 'geo:34.24123,-84.13988');

  const trucks = [gpsPoint(34.21, -84.11), gpsPoint(34.25, -84.2)];
  const pts = [...day(6), ...trucks];
  /* computeInputHash itself may write (a pre-existing read path), so the revision is read after it. */
  const hash0 = await computeInputHash(db, '2030-01-05');
  const rev0 = revision(raw);
  const before = g.billed;
  const r = await geo.computeTravelMatrix(LIVE, db, pts, { fetchImpl: g.fetch, originsOnly: [7, 8], screen: 'rolling' });
  eq('a repair from two trucks is road data', r.basis, 'REAL_ROAD_DATA');
  eq('  buying only the trucks’ rows: 2 x 7 = 14 elements (the grid was 81)', g.billed - before, 14);
  eq('  as one 2 x 7 request', g.rects.at(-1), [2, 7]);
  eq('  nobody drives TO a truck: that leg has no answer, never a guess', r.matrix.minutes(1, 7), null);
  ok('  and the truck to a customer is real', r.matrix.minutes(7, 1) > 0, r.matrix.minutes(7, 1));
  const gps = rows(raw, `origin_key LIKE 'gps:%'`);
  ok('  its rows expire after a day (where a truck was is location data)', gps.length === 14 &&
    gps.every((x) => Date.parse(x.expires_at) - Date.now() <= 24 * 3600000 + 5000), gps.length);
  eq('  buying them did not move the planning authority (0119 triggers)', revision(raw), rev0);
  eq('  nor the input hash of any sent day', await computeInputHash(db, '2030-01-05'), hash0);
  /* The trucks are still parked, a few metres off. */
  const later = [...day(6), gpsPoint(34.21003, -84.11002), gpsPoint(34.25004, -84.20001)];
  const mid = g.billed;
  await geo.computeTravelMatrix(LIVE, db, later, { fetchImpl: g.fetch, originsOnly: [7, 8], screen: 'rolling' });
  eq('a parked truck is the same point: free', g.billed - mid, 0);
  /* A customer leg written still moves both, as it always has. */
  await geo.computeTravelMatrix(LIVE, db, day(7), { fetchImpl: g.fetch });
  ok('a customer leg still advances the planning authority', revision(raw) > rev0, [rev0, revision(raw)]);
  ok('  and the input hash', (await computeInputHash(db, '2030-01-05')) !== hash0);
  const mig = read('migrations/0119_maps_cost.sql');
  ok('0119 recreates all three travel triggers with WHEN ... NOT LIKE \'gps:%\'',
    (mig.match(/WHEN (NEW|OLD)\.origin_key NOT LIKE 'gps:%'/g) || []).length === 3);
  ok('day-commit leaves gps legs out of the hash', /FROM travel_matrix_cache\s+WHERE origin_key NOT LIKE 'gps:%'/.test(read('functions/_lib/day-commit.mjs')));
}

console.log('\n== 6. one place, one key ==');
{
  eq('an order is its typed address', geo.orderMatrixPoint({ address: ' 12 Elm St ', geocode_lat: 34.1, geocode_lng: -84.1 }), { address: '12 Elm St' });
  eq('  its pin only when there is no address', geo.orderMatrixPoint({ address: '', geocode_lat: 34.1, geocode_lng: -84.1 }), { latitude: 34.1, longitude: -84.1 });
  eq('  a NULL pin read as (0, 0) is not a house', geo.orderMatrixPoint({ address: '', geocode_lat: 0, geocode_lng: 0 }), { address: '' });
  const roll = read('functions/_lib/rolling-dispatch.mjs');
  ok('the rolling repair names the barn as homeBasePoint() returns it', /points\.push\(barn \|\| \{ address: '' \}\)/.test(roll));
  ok('  and never builds it from barn.lat / barn.lng again', !/latitude: barn\.lat|longitude: barn\.lng/.test(roll));
  ok('  names customers with orderMatrixPoint', /points\.push\(orderMatrixPoint\(o\)\)/.test(roll));
  ok('  trucks with gpsPoint, as origins only', /gpsPoint\(r\.anchor\.lat, r\.anchor\.lng\)/.test(roll) && /originsOnly: truckIdx/.test(roll));
  for (const [file, re] of [['functions/api/operator/plan.js', /orders\.map\(orderMatrixPoint\)/],
    ['functions/_lib/day-inputs.mjs', /orders\.map\(orderMatrixPoint\)/],
    ['functions/api/operator/suggest-assignments.js', /orders\.map\(orderMatrixPoint\)/],
    ['functions/api/operator/reload-point.js', /orders\.map\(orderMatrixPoint\)/]]) {
    ok('  ' + file.split('/').pop() + ' names customers the same way', re.test(read(file)));
  }
  /* Two deliveries at one address (a Senior's three): one place, a zero leg, bought once. */
  const { db } = freshDb();
  const g = google();
  const same = [BARN, customers(1)[0], customers(1)[0], customers(1, 9)[0]];
  const r = await geo.computeTravelMatrix(LIVE, db, same, { fetchImpl: g.fetch });
  eq('two stops at one house are 0 minutes apart', [r.ok, r.matrix.minutes(1, 2)], [true, 0]);
  eq('  and their legs are bought once (3 places: 9 elements, not 16)', g.billed, 9);
}

console.log('\n== 7. the meter: every call, by screen, with what Google billed ==');
{
  const { raw, db } = freshDb();
  const g = google();
  await geo.computeTravelMatrix(LIVE, db, day(4), { fetchImpl: g.fetch, screen: 'plan', date: '2030-01-05' });
  await geo.computeTravelMatrix(LIVE, db, day(4), { fetchImpl: g.fetch, screen: 'plan', date: '2030-01-05' });
  await geo.computeTravelMatrix(LIVE, db, [BARN, customers(1, 30)[0]], { fetchImpl: g.fetch, screen: 'distance' });
  const meter = raw.prepare(`SELECT screen, outcome, elements_billed, elements_needed, elements_cached, delivery_date FROM travel_matrix_usage ORDER BY created_at, rowid`).all();
  eq('three calls, three rows', meter.length, 3);
  eq('  a fetch, a cache hit and a fee check', meter.map((m) => [m.screen, m.outcome, m.elements_billed]),
    [['plan', 'FETCHED', 25], ['plan', 'CACHE_HIT', 0], ['distance', 'FETCHED', 4]]);
  eq('  with the day it was for', meter[0].delivery_date, '2030-01-05');
  const cols = raw.prepare(`SELECT name FROM pragma_table_info('travel_matrix_usage')`).all().map((c) => c.name);
  ok('  and no address column anywhere in it', !cols.some((c) => /addr|street|lat|lng|key/.test(c)), cols);
  const u = await geo.matrixUsage(db, '2000-01-01T00:00:00.000Z', {});
  eq('the month in one figure', [u.elements_billed, u.by_screen.plan.elements_billed, u.by_screen.distance.elements_billed], [29, 25, 4]);
  eq('  against the ceiling', [u.ceiling, u.over_ceiling], [40000, false]);
  ok('system-status reports it', /matrixUsage\(db, m\.toISOString\(\), context\.env\)/.test(read('functions/api/operator/system-status.js')));
  ok('export classifies both new tables', /travel_matrix_usage:/.test(read('functions/api/operator/export.js')) && /rolling_auto_answers:/.test(read('functions/api/operator/export.js')));
}

console.log('\n== 8. past the monthly ceiling: no purchase, cached roads first, then estimates, and it says so ==');
{
  eq('the default ceiling is 40,000 elements (maps analysis 11/7: ~13-25k a month after the fix)', geo.MATRIX_MONTHLY_ELEMENT_CEILING, 40000);
  eq('  HSF_MATRIX_MONTHLY_ELEMENTS overrides it', geo.matrixCeiling({ HSF_MATRIX_MONTHLY_ELEMENTS: '25000' }), 25000);
  eq('  a nonsense value keeps the default', geo.matrixCeiling({ HSF_MATRIX_MONTHLY_ELEMENTS: 'lots' }), 40000);
  const { raw, db } = freshDb();
  const g = google();
  await geo.computeTravelMatrix(LIVE, db, day(4), { fetchImpl: g.fetch, screen: 'plan' });
  ins(raw, 'travel_matrix_usage', { id: 'mxu_spent', screen: 'plan', outcome: 'FETCHED', elements_billed: 39990, created_at: new Date().toISOString() });
  const before = g.calls;
  const env = { ...LIVE };
  const cached = await geo.computeTravelMatrix(env, db, day(4), { fetchImpl: g.fetch, screen: 'plan' });
  eq('a day already on file is still real road data past the ceiling', [cached.ok, cached.basis], [true, 'REAL_ROAD_DATA']);
  const over = await geo.computeTravelMatrix(env, db, day(5), { fetchImpl: g.fetch, screen: 'plan', date: '2030-01-05' });
  eq('a new order past the ceiling buys nothing', g.calls - before, 0);
  eq('  and is named', [over.ok, over.status, over.called_provider], [false, 'BUDGET_CEILING', false]);
  ok('  in words the plan shows', /road-data budget/.test(over.note) && /Read the stop order before sending/.test(over.note), over.note);
  const m = over.fallback_matrix;
  eq('  its fallback is labelled ESTIMATED, so the plan is a CAPACITY DRAFT', [m.basis, m.degraded], ['ESTIMATED', true]);
  const real = cached.matrix;
  eq('  roads on file are used as they are', m.minutes(1, 2), real.minutes(1, 2));
  eq('  and the new house is the estimator’s guess (15 to the barn, 12 between stops)', [m.minutes(5, 0), m.minutes(5, 1)], [15, 12]);
  eq('  20 legs from the cache, 10 estimated', [m.legs_from_cache, m.legs_estimated], [20, 10]);
  const meter = raw.prepare(`SELECT outcome FROM travel_matrix_usage WHERE outcome = 'CEILING'`).all();
  eq('  and the meter records the refusal', meter.length, 1);
  /* A long-distance fee is never quoted from an estimate. */
  const { roadFromBarn } = await import('../../functions/_lib/long-distance.mjs');
  const fee = await roadFromBarn(env, db, customers(1, 70)[0].address,
    { computeTravelMatrix: geo.computeTravelMatrix, homeBasePoint: async () => BARN, fetchImpl: g.fetch });
  eq('  a fee check past the ceiling is "not available", never the 15-minute guess', [fee.available, fee.reason], [false, 'BUDGET_CEILING']);
  const plan = read('functions/api/operator/plan.js');
  ok('plan.js plans from the fallback and carries the note', /matrix = road\.fallback_matrix;[^\n]*mapBudgetNote = road\.note/.test(plan) && /plan\.map_budget_note = mapBudgetNote/.test(plan));
  const op = read('operator/operator.js');
  ok('the Operator shows it on the send bar and in the review details', /data-map-budget/.test(op) && /pl\.map_budget_note \|\|/.test(op));
}

console.log('\n== 9. Google failing still never lies, and nothing is kept from nothing ==');
{
  const { raw, db } = freshDb();
  const g = google({ fail: true });
  const r = await geo.computeTravelMatrix(LIVE, db, day(3), { fetchImpl: g.fetch, screen: 'plan' });
  eq('a 503 is an ERROR that falls back to estimates', [r.ok, r.status, r.falls_back_to, r.http_status], [false, 'ERROR', 'ESTIMATED', 503]);
  eq('  nothing cached', rows(raw).length, 0);
  eq('  nothing billed in the meter', raw.prepare(`SELECT elements_billed AS b, outcome FROM travel_matrix_usage`).all().map((x) => [x.outcome, x.b]), [['FAILED', 0]]);
}

console.log('\n== 10. the purchase plan ==');
{
  const all = (n) => { const m = []; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) m.push([i, j]); return m; };
  eq('nothing on file: one N x N request', geo.planMatrixPurchase(all(5)).map((r) => [r.origins.length, r.dests.length]), [[5, 5]]);
  const newPoint = [[4, 0], [4, 1], [4, 2], [4, 3], [0, 4], [1, 4], [2, 4], [3, 4]];
  eq('one new point: two rectangles, 8 elements', geo.planMatrixPurchase(newPoint).map((r) => [r.origins, r.dests]),
    [[[4], [0, 1, 2, 3]], [[0, 1, 2, 3], [4]]]);
  eq('one expired leg: one element', geo.planMatrixPurchase([[2, 3]]).map((r) => [r.origins, r.dests]), [[[2], [3]]]);
  const scattered = [];
  for (let i = 0; i < 20; i++) scattered.push([i, (i * 7 + 3) % 20 === i ? (i + 1) % 20 : (i * 7 + 3) % 20]);
  ok('scattered expiries never become more than 8 requests', geo.planMatrixPurchase(scattered).length <= 8, geo.planMatrixPurchase(scattered).length);
  const big = geo.planMatrixPurchase(all(30));
  ok('every request fits Google: <= 625 elements and <= 50 waypoints',
    big.every((r) => r.origins.length * r.dests.length <= 625 && r.origins.length + r.dests.length <= 50), big.map((r) => [r.origins.length, r.dests.length]));
  const covered = new Set(); for (const r of big) for (const o of r.origins) for (const d of r.dests) covered.add(o + ',' + d);
  ok('  and together they cover every missing leg', all(30).every(([o, d]) => covered.has(o + ',' + d)));
}

console.log('\n' + '-'.repeat(45));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
